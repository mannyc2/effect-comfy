/**
 * Backends that come and go, as autoscaled or rented GPU workers do: one
 * joins the pool once its ComfyUI is ready and warm, and leaves once it is
 * idle. `ComfyLifecycle` (in `effect-comfy`) does the same for one ComfyUI
 * through a `ComfyClient`; these work through the pool's own connection to
 * the backend, and its own checks:
 *
 * - `waitUntilReady` asks for the backend's node classes as the pool's
 *   capability discovery does (`ComfyBackends.refreshCapabilities`, outside
 *   the circuit breaker), until it answers with those a caller names, which
 *   also fills the cache `ComfyRouter.capabilityFilter` reads, and
 *   answers what a health probe reads (its queue and its stats). Then it
 *   forgets the health probes that failed while the backend started
 *   (`resetCircuit`) and probes it once (`probe`), so its snapshot is
 *   `Healthy` with its queue and VRAM, rather than `Unhealthy` until the
 *   next periodic probe.
 * - `warmup` runs workflows on the backend itself, not through the router,
 *   so it works on a backend that takes no pooled work yet. It opens the
 *   backend's WebSocket, as `BackendSpec.eagerConnect` does, and also loads
 *   the models the workflows use, which a connection alone does not.
 * - `drainWhenIdle` drains the backend (`ComfyBackends.drain`: no new pooled
 *   work), then waits until no pooled call holds it (`inFlight` is 0) and its
 *   queue is empty.
 * - `join` registers the backend drained (`DynamicComfyBackends.register`
 *   with `draining: true`), waits until it is ready, warms it up, then puts
 *   it in rotation (`Registration.undrain`); `leave` drains it, waits, and deregisters it.
 *
 * Each wait is bounded, and fails with `BackendNotReady` or `BackendNotIdle`,
 * naming the backend and what the last check found.
 *
 * @since 0.0.4
 */
import { Array, Duration, Effect, HashSet, Option, Ref, Schema, Stream } from "effect"
import type { DrainOptions, ReadyOptions, WarmupError } from "../ComfyLifecycle.ts"
import { ComfyRequestError } from "../ComfyError.ts"
import { Queue } from "../ComfySchema.ts"
import {
  drainTimeout,
  queueSummary,
  readinessMessage,
  readySettings,
  untilEmpty,
  untilReady
} from "../internal/lifecycle.ts"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import { type BackendSpec, ComfyBackends, DynamicComfyBackends } from "./ComfyBackends.ts"
import { UnknownBackend } from "./PoolError.ts"
import { BackendHealth, BackendId } from "./PoolSchema.ts"

/**
 * The backend was not ready within `timeout`. `lastError` is why the last
 * check failed when the backend's ComfyUI did not answer it; `missingNodeClasses`
 * the node classes the last answer lacked. Both are empty when no check
 * ended in time.
 *
 * @since 0.0.4
 * @category errors
 */
export class BackendNotReady extends Schema.TaggedError<BackendNotReady, { readonly brand: unique symbol }>()(
  "BackendNotReady",
  {
    backendId: BackendId,
    timeout: Schema.Duration,
    lastError: Schema.optional(ComfyRequestError),
    missingNodeClasses: Schema.Array(Schema.String)
  }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    return `The ComfyUI backend "${this.backendId}" ${readinessMessage(this)}`
  }
}

/**
 * The backend was not idle within `timeout`: `inFlight` pooled calls still
 * held it, or its queue (as last read, in `queue`) was not empty. It stays
 * registered and draining. With `undrained` (since 0.0.12) the wait ended early,
 * because `undrain` put the backend back in rotation.
 *
 * @since 0.0.4
 * @category errors
 */
export class BackendNotIdle extends Schema.TaggedError<BackendNotIdle, { readonly brand: unique symbol }>()(
  "BackendNotIdle",
  {
    backendId: BackendId,
    timeout: Schema.Duration,
    inFlight: Schema.Int,
    queue: Schema.optional(Queue),
    undrained: Schema.optional(Schema.Boolean)
  }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    const calls = this.inFlight > 0 ? `: ${this.inFlight} pooled calls in progress` : ""
    const wait =
      this.undrained === true ? "was put back in rotation" : `was not idle within ${Duration.format(this.timeout)}`
    return `The ComfyUI backend "${this.backendId}" ${wait}${calls}${queueSummary(this.queue)}`
  }
}

/**
 * Waits until backend `id` answers with its node classes, every class of
 * `nodeClasses` among them, and with the queue and stats a health probe reads: at
 * once, then every `interval`, for at most `timeout` in all, then fails with
 * `BackendNotReady`. Once it is ready, its circuit
 * is reset and it is probed, so the pool routes to it at once, unless it is
 * draining. It works on any pool, so a static pool's backends can be waited
 * for at startup too.
 *
 * **Example** (Waiting for a backend of a pool)
 *
 * ```ts import.meta.vitest
 * import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
 * import { Effect, Layer } from "effect"
 * import { FetchHttpClient } from "effect/http"
 * import { ComfyConnection } from "effect-comfy"
 * import { ComfyBackends, PoolLifecycle, PoolSchema } from "effect-comfy/pool"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * const gpu = PoolSchema.BackendId.make("gpu-0")
 *
 * const program = Effect.gen(function* () {
 *   const { baseUrl } = yield* ComfyConnection.ComfyConnection
 *   const pool = ComfyBackends.layer({ "gpu-0": { connection: { baseUrl } } }, { healthCheckInterval: false })
 *   return yield* Effect.gen(function* () {
 *     yield* PoolLifecycle.waitUntilReady(gpu, { nodeClasses: ["KSampler"] })
 *     const backends = yield* ComfyBackends.ComfyBackends
 *     return (yield* backends.snapshot(gpu)).health._tag
 *   }).pipe(Effect.provide(pool))
 * })
 *
 * const Env = Layer.mergeAll(
 *   FakeComfy.layer.pipe(Layer.provide(NodeHttpServer.layerTest)),
 *   FetchHttpClient.layer,
 *   NodeSocket.layerWebSocketConstructor
 * )
 *
 * await Effect.runPromise(Effect.provide(program, Env)) // => "Healthy"
 * ```
 *
 * @since 0.0.4
 * @category lifecycle
 */
export const waitUntilReady = Effect.fnUntraced(function* (
  id: BackendId,
  options?: ReadyOptions
): Effect.fn.Return<void, UnknownBackend | BackendNotReady, ComfyBackends> {
  const settings = yield* readySettings(options)
  const backends = yield* ComfyBackends
  // `probe` keeps a failure to itself, and a draining backend's snapshot does
  // not show one, so what it reads is asked for here, where a failure is
  // tried again and named.
  const healthy = Effect.scoped(
    Effect.flatMap(backends.get(id), (handle) =>
      Effect.all([handle.procedures.GetQueue(undefined), handle.procedures.GetSystemStats(undefined)], {
        concurrency: 2,
        discard: true
      })
    )
  )
  yield* untilReady(
    Effect.map(
      Effect.tap(backends.refreshCapabilities(id), () => healthy),
      (classes) => (nodeClass: string) => HashSet.has(classes, nodeClass)
    ),
    settings,
    (last) =>
      new BackendNotReady({
        backendId: id,
        timeout: settings.timeout,
        ...Option.match(last.lastError, { onNone: () => ({}), onSome: (lastError) => ({ lastError }) }),
        missingNodeClasses: last.missingNodeClasses
      })
  )
  // The probes that failed while the backend started count against it, and
  // may have opened its circuit, which would keep it out of rotation.
  yield* backends.resetCircuit(id)
  yield* backends.probe(id)
})

/**
 * Runs each workflow to its end on backend `id`, one after the other,
 * through the pool's connection to it rather than the router: a backend
 * that is draining, as one that is joining is, takes them too. What a
 * warm-up workflow should be is as `ComfyLifecycle.warmup` says.
 *
 * @since 0.0.4
 * @category lifecycle
 */
export const warmup = Effect.fnUntraced(function* (
  id: BackendId,
  workflows: ReadonlyArray<ApiWorkflow>
): Effect.fn.Return<void, UnknownBackend | WarmupError, ComfyBackends> {
  const backends = yield* ComfyBackends
  yield* Effect.forEach(
    workflows,
    (workflow) =>
      Effect.scoped(Effect.flatMap(backends.get(id), (handle) => Stream.runDrain(handle.procedures.Run({ workflow })))),
    { discard: true }
  )
})

/**
 * Drains backend `id`, so the pool sends it no new work, then waits until
 * no pooled call holds it (a call that reserved it before the drain may
 * still queue a prompt) and nothing runs or waits in its queue, for at most
 * `timeout`, then fails with `BackendNotIdle`. The backend stays draining
 * either way: `undrain` puts it back, and ends a wait that goes on, and
 * `deregister` removes it. It fails with `ComfyRequestError` when the backend's
 * ComfyUI stops answering.
 *
 * @since 0.0.4
 * @category lifecycle
 */
export const drainWhenIdle = Effect.fnUntraced(function* (
  id: BackendId,
  options?: DrainOptions
): Effect.fn.Return<void, UnknownBackend | BackendNotIdle | ComfyRequestError, ComfyBackends> {
  const timeout = yield* drainTimeout(options)
  const backends = yield* ComfyBackends
  yield* backends.drain(id)
  const inFlight = yield* Ref.make(0)
  const seen = yield* Ref.make(Option.none<Queue>())
  const notIdle = (why: Pick<BackendNotIdle, "undrained">) =>
    Effect.flatMap(Effect.all([Ref.get(inFlight), Ref.get(seen)]), ([calls, queue]) =>
      Effect.fail(
        new BackendNotIdle({
          backendId: id,
          timeout,
          inFlight: calls,
          ...Option.match(queue, { onNone: () => ({}), onSome: (last) => ({ queue: last }) }),
          ...why
        })
      )
    )
  const snapshots = Stream.mapEffect(backends.changes, (all) =>
    Array.findFirst(all, (each) => each.id === id).pipe(
      Effect.fromOption,
      Effect.mapError(() => new UnknownBackend({ backendId: id })),
      Effect.tap((snapshot) => Ref.set(inFlight, snapshot.inFlight))
    )
  )
  const callsDone = Stream.runHead(Stream.filter(snapshots, (snapshot) => snapshot.inFlight === 0))
  const queueEmpty = Effect.scoped(
    Effect.flatMap(backends.get(id), (handle) => untilEmpty(handle.procedures.QueueStatus(undefined), seen))
  )
  const undrained = Stream.runHead(Stream.filter(snapshots, ({ health }) => !BackendHealth.guards.Draining(health)))
  yield* Effect.andThen(callsDone, queueEmpty).pipe(
    Effect.raceFirst(Effect.andThen(undrained, notIdle({ undrained: true }))),
    Effect.timeoutOrElse({ duration: timeout, orElse: () => notIdle({}) })
  )
})

/**
 * What `join` waits for and runs before the backend takes work.
 *
 * @since 0.0.4
 * @category models
 */
export interface JoinOptions {
  /** How to wait until the backend is ready. */
  readonly ready?: ReadyOptions | undefined
  /** The workflows to warm the backend up with, once ready. None by default. */
  readonly warmup?: ReadonlyArray<ApiWorkflow> | undefined
}

/**
 * Adds backend `id` to a dynamic pool once it is ready: registers it
 * draining, so no pooled work reaches it yet, waits until it is ready, warms
 * it up, then puts it in rotation. A backend that is not ready in time, or
 * whose warm-up fails, is deregistered again, so the pool is left without
 * it; so is one whose join is interrupted. An `id` already in the pool is
 * replaced, as `register` replaces it, and taken out of rotation until the
 * new one is ready. A join whose backend is registered anew before it ends
 * leaves the newer one as it is, and fails: with `UnknownBackend`, or as its
 * own wait or warm-up did.
 *
 * Give a machine without the disk of the one before it a new `id`. A file's ref
 * names its backend by the `id` alone (`ImageRef.backend`), so an old picture's
 * would give the new machine's file of that name.
 *
 * **Example** (A GPU worker that joins once warm, and leaves once idle)
 *
 * ```ts import.meta.vitest
 * import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
 * import { Effect, Layer } from "effect"
 * import { FetchHttpClient } from "effect/http"
 * import { ComfyConnection } from "effect-comfy"
 * import { ComfyBackends, PoolLifecycle, PoolSchema } from "effect-comfy/pool"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const gpu = PoolSchema.BackendId.make("gpu-0")
 *
 * const program = Effect.gen(function* () {
 *   const { baseUrl } = yield* ComfyConnection.ComfyConnection
 *   yield* PoolLifecycle.join(gpu, { connection: { baseUrl } }, { warmup: [Samples.txt2img] })
 *   const backends = yield* ComfyBackends.ComfyBackends
 *   const joined = (yield* backends.snapshot(gpu)).health._tag
 *   yield* PoolLifecycle.leave(gpu)
 *   return [joined, yield* backends.ids]
 * })
 *
 * const Env = Layer.mergeAll(
 *   FakeComfy.layer.pipe(Layer.provide(NodeHttpServer.layerTest)),
 *   ComfyBackends.layerDynamic({}, { healthCheckInterval: false }).pipe(
 *     Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor])
 *   )
 * )
 *
 * await Effect.runPromise(Effect.provide(program, Env)) // => ["Healthy", []]
 * ```
 *
 * @since 0.0.4
 * @category lifecycle
 */
export const join = Effect.fnUntraced(function* (
  id: BackendId,
  spec: BackendSpec,
  options?: JoinOptions
): Effect.fn.Return<void, UnknownBackend | BackendNotReady | WarmupError, ComfyBackends | DynamicComfyBackends> {
  const dynamic = yield* DynamicComfyBackends
  // Only the waits can be interrupted, so the backend is never left draining
  // between being registered, warm and in rotation.
  yield* Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(dynamic.register(id, spec, { draining: true }), (registration) =>
      restore(Effect.andThen(waitUntilReady(id, options?.ready), warmup(id, options?.warmup ?? []))).pipe(
        Effect.onError(() => registration.deregister),
        Effect.andThen(registration.undrain)
      )
    )
  )
})

/**
 * Removes backend `id` from a dynamic pool once it is idle: drains it,
 * waits as `drainWhenIdle` does, then deregisters it. When the wait fails,
 * the backend stays registered and draining, for the caller to remove
 * anyway (`deregister`) or put back (`undrain`).
 *
 * It removes only the backend it was asked to. When someone puts it back
 * meanwhile, or registers another under the same id, that one stays, and this
 * fails: with `BackendNotIdle`, whose `undrained` says so, or `UnknownBackend`.
 *
 * @since 0.0.4
 * @category lifecycle
 */
export const leave = Effect.fnUntraced(function* (
  id: BackendId,
  options?: DrainOptions
): Effect.fn.Return<void, UnknownBackend | BackendNotIdle | ComfyRequestError, ComfyBackends | DynamicComfyBackends> {
  const dynamic = yield* DynamicComfyBackends
  const registration = yield* dynamic.registration(id)
  yield* drainWhenIdle(id, options)
  if (!(yield* registration.deregisterDrained)) {
    return yield* new UnknownBackend({ backendId: id })
  }
  return undefined
})
