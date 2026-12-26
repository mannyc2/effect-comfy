/**
 * A pool of fake ComfyUIs, over a network that a test cuts and restores for
 * each of them.
 */
import { NodeHttpClient, NodeSocket } from "@effect/platform-node"
import { Array, Context, Effect, Layer, MutableRef, Option, Record, Ref, Stream } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { Socket } from "effect/socket"
import { ClusterClient, HostObservability } from "../src/host/index.ts"
import { ComfyClient, ComfyConnection } from "../src/index.ts"
import {
  ComfyBackends,
  ComfyPool,
  ComfyRouter,
  PoolAffinity,
  PoolHooks,
  PoolSchema,
  type PromptDirectory
} from "../src/pool/index.ts"
import { internalsOf } from "../src/pool/internal/backendInternals.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { nodeHttpServer } from "./FakeComfyNode.ts"
import { type Network, refusedSocket, routed, up } from "./network.ts"

/** What `openPool` and the clients of a host need of the platform. */
export const Platform = Layer.merge(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

export const gpu0 = PoolSchema.BackendId.make("gpu-0")
export const gpu1 = PoolSchema.BackendId.make("gpu-1")
export const gpu2 = PoolSchema.BackendId.make("gpu-2")

/** One ComfyUI of a pool: what the pool is told of it, without where it is, and what the fake has. */
export interface Gpu extends Omit<ComfyBackends.BackendSpec, "connection"> {
  readonly connection?: Omit<ComfyConnection.Options, "baseUrl">
  readonly fake?: FakeComfy.Options
}

type Procedures = ComfyBackends.BackendHandle["procedures"]

export interface PoolSetup extends ComfyBackends.PoolOptions {
  /** With a circuit breaker, set so. */
  readonly breaker?: ComfyBackends.CircuitBreakerOptions
  readonly storage?: PoolSchema.StorageMode
  /** Whose saved workflows its clients read and write. */
  readonly userdataBackend?: PoolSchema.BackendId | "shared"
  /** With a router that ranks the backends so, whatever they do. */
  readonly order?: ReadonlyArray<PoolSchema.BackendId>
  /** With this client of Node's, rather than undici's. */
  readonly http?: Layer.Layer<HttpClient.HttpClient>
  /** Counts what it does in the program's metrics. */
  readonly metrics?: boolean
  /** With this router, unless `order` is given. */
  readonly router?: Layer.Layer<ComfyRouter.ComfyRouter, never, ComfyBackends.ComfyBackends>
  /** Told of what the pool does, in place of what `healthChanges`, `decisions` and `failovers` are told. */
  readonly hooks?: PoolHooks.PoolHooks["Service"]
  /** Which of the models that a run loads a router goes by. */
  readonly affinity?: PoolAffinity.Options
  /** With this directory of prompts, rather than one of its own. */
  readonly directory?: Layer.Layer<PromptDirectory.PromptDirectory>
}

const routerInOrder = (order: ReadonlyArray<PoolSchema.BackendId>) =>
  Layer.succeed(
    ComfyRouter.ComfyRouter,
    ComfyRouter.ComfyRouter.of({
      route: (request, candidates) =>
        Effect.map(ComfyRouter.filterEligible(request, candidates), (eligible) => {
          const ranked = Array.filter(order, (id) => Array.some(eligible, (each) => each.id === id))
          return Array.isReadonlyArrayNonEmpty(ranked) ? ranked : Array.map(eligible, ({ id }) => id)
        })
    })
  )

/** A fake ComfyUI, and where it is. */
export const openFake = (options: FakeComfy.Options = {}) =>
  Effect.map(Layer.build(FakeComfy.layerWith(options).pipe(Layer.provide(nodeHttpServer))), (context) => {
    const connection = Context.get(context, ComfyConnection.ComfyConnection)
    return { fake: Context.get(context, FakeComfy.Fake), connection, baseUrl: connection.baseUrl }
  })

/** What a health is called. */
export const nameOf = (health: PoolSchema.BackendHealth): string =>
  PoolSchema.BackendHealth.match(health, {
    Unknown: () => "Unknown",
    Healthy: () => "Healthy",
    Degraded: () => "Degraded",
    Unhealthy: () => "Unhealthy",
    Draining: () => "Draining"
  })

/** How many prompts a backend's queue has, as the pool knows it. */
export const queueOf = ({ queuePending, queueRunning }: PoolSchema.BackendSnapshot): number =>
  queueRunning + queuePending

/**
 * A pool of `gpu-0`, `gpu-1` and so on, one for each of `gpus`, whose members
 * can change. It probes none of them by itself, unless `options` say so.
 */
export const openPool = Effect.fnUntraced(function* (
  gpus: ReadonlyArray<Gpu>,
  {
    affinity,
    breaker,
    directory,
    hooks,
    http: client = NodeHttpClient.layerUndici,
    metrics = false,
    order,
    router,
    storage,
    userdataBackend,
    ...options
  }: PoolSetup = {}
) {
  const webSocket = yield* Socket.WebSocketConstructor
  const servers = yield* Effect.forEach(gpus, ({ fake }) => openFake(fake))
  // Closed before the servers are: they wait for a request that was given up half way.
  const http = Context.get(yield* Layer.build(client), HttpClient.HttpClient)
  const networks = MutableRef.make<Readonly<Record<string, Network>>>({})
  const networkOf = (url: string) => Option.getOrElse(Record.get(MutableRef.get(networks), new URL(url).host), () => up)
  const specs = Array.zipWith(gpus, servers, ({ connection, fake: _fake, ...spec }, { baseUrl }) => ({
    ...spec,
    connection: { ...connection, baseUrl }
  }))
  const changes = yield* Ref.make<ReadonlyArray<readonly [id: string, from: string, to: string]>>([])
  const decisions = yield* Ref.make<ReadonlyArray<readonly [procedure: string, backend: string, pinned: boolean]>>([])
  const failovers = yield* Ref.make<
    ReadonlyArray<readonly [procedure: string, from: string, to: string, reason: string]>
  >([])

  // Another pool of the same ComfyUIs, as when a program starts again.
  const start = Effect.gen(function* () {
    const context = yield* Layer.build(
      Layer.merge(
        Layer.provideMerge(ComfyPool.toComfyClient, ComfyPool.layerClient({ storage, userdataBackend })),
        ClusterClient.layerControl
      ).pipe(
        Layer.provide(PoolAffinity.layer(affinity)),
        Layer.provideMerge(directory ?? Layer.empty),
        Layer.provideMerge(order === undefined ? (router ?? Layer.empty) : routerInOrder(order)),
        Layer.provideMerge(
          ComfyBackends.layerDynamic(
            Record.fromEntries(Array.map(specs, (spec, index) => [`gpu-${index}`, spec] as const)),
            { healthCheckInterval: false, initialProbe: false, ...options }
          )
        ),
        Layer.provideMerge(breaker === undefined ? Layer.empty : ComfyBackends.layerCircuitBreaker(breaker)),
        Layer.provideMerge(metrics ? HostObservability.layerMetrics : Layer.empty),
        Layer.provideMerge(
          Layer.succeed(
            PoolHooks.PoolHooks,
            PoolHooks.PoolHooks.of({
              onBackendHealthChange: ({ backendId, from, to }) =>
                Ref.update(changes, (all) => Array.append(all, [backendId, nameOf(from), nameOf(to)] as const)),
              onRouteDecision: ({ backendId, pinned, procedure }) =>
                Ref.update(decisions, (all) => Array.append(all, [procedure, backendId, pinned] as const)),
              onFailover: ({ from, procedure, reason, to }) =>
                Ref.update(failovers, (all) => Array.append(all, [procedure, from, to, reason] as const)),
              ...hooks
            })
          )
        ),
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => routed(http, () => networkOf(request.url).http).execute(request))
          )
        ),
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor, (url, protocols) =>
            networkOf(url).sockets ? webSocket(url, protocols) : refusedSocket
          )
        )
      )
    )
    const backends = Context.get(context, ComfyBackends.ComfyBackends)
    /** Waits, without moving the clock, until the pool's snapshot of a backend is as `holds` says. */
    const until = (id: PoolSchema.BackendId, holds: (snapshot: PoolSchema.BackendSnapshot) => boolean) =>
      Effect.asVoid(
        Stream.runHead(
          Stream.filter(backends.changes, (all) => Array.some(all, (each) => each.id === id && holds(each)))
        )
      )
    return {
      context,
      backends,
      dynamic: Context.get(context, ComfyBackends.DynamicComfyBackends),
      pool: Context.get(context, ComfyPool.PoolClient),
      /** `pool` for a program that knows a single ComfyUI. */
      comfy: Context.get(context, ComfyClient.ComfyClient),
      control: Context.get(context, ClusterClient.ClusterControl),
      /** Does `effect` as a call to a backend, which its circuit counts. */
      inCircuit: <A, E>(id: PoolSchema.BackendId, effect: Effect.Effect<A, E>) =>
        Effect.flatMap(internalsOf(backends).circuitBreaker, (service) =>
          Effect.flatMap(Effect.fromOption(service), (circuits) =>
            circuits.execute(effect, { key: ComfyBackends.circuitKey(id) })
          )
        ),
      /** Asks one ComfyUI on the pool's own connection to it, which tells the pool nothing of the call. */
      on: <A, E, R>(id: PoolSchema.BackendId, ask: (procedures: Procedures) => Effect.Effect<A, E, R>) =>
        Effect.scoped(Effect.flatMap(backends.get(id), ({ procedures }) => ask(procedures))),
      until,
      /** `until` its health is called `name`. */
      untilHealth: (id: PoolSchema.BackendId, name: string) => until(id, ({ health }) => nameOf(health) === name)
    }
  })

  return {
    ...(yield* start),
    start,
    fakes: Array.map(servers, ({ fake }) => fake),
    specs,
    /** How the health of the backends changed, as `PoolHooks` tells it. */
    healthChanges: Ref.get(changes),
    /** Which backend was chosen for each call, as `PoolHooks` tells it. */
    decisions: Ref.get(decisions),
    /** Which calls went on from one backend to the next, and why, as `PoolHooks` tells it. */
    failovers: Ref.get(failovers),
    /** Changes the network between the pool and one backend. */
    reach: (id: PoolSchema.BackendId, network: Network) =>
      Effect.sync(() => {
        const ofBackend = Array.filter(specs, (_, index) => id === `gpu-${index}`)
        const cut = Record.fromEntries(Array.map(ofBackend, ({ connection }) => [connection.baseUrl.host, network]))
        MutableRef.update(networks, (all) => ({ ...all, ...cut }))
      })
  }
})
