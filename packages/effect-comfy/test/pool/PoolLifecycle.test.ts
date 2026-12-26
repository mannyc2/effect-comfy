import { NodeHttpClient, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Formatter,
  HashMap,
  HashSet,
  Latch,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
  Scope,
  Stream,
  String,
  SubscriptionRef
} from "effect"
import { HttpClient, HttpClientError } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfyError } from "../../src/index.ts"
import { ComfyBackends, ComfyPool, PoolError, PoolLifecycle, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

// ComfyUI caches what a node made, so each warm-up workflow has a seed of its own.
const workflow = (classType: string, seed = 1) => ({
  "3": { class_type: classType, inputs: { seed } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

const makeFakeBackend = Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))).pipe(
  Effect.map((context) => ({
    fake: Context.get(context, FakeComfy.Fake),
    baseUrl: Context.get(context, ComfyConnection.ComfyConnection).baseUrl
  }))
)

const originOf = (url: URL) => url.origin

const countOf = (urls: ReadonlyArray<string>, url: URL, path: string) =>
  Array.filter(urls, (sent) => sent === `${url.origin}${path}`).length

/**
 * Two fake ComfyUIs and a dynamic pool, which reaches each through an
 * `HttpClient` that refuses every request to a server in `down`, as for a
 * GPU still booting, and counts the GET requests for each URL.
 */
const makePool = Effect.gen(function* () {
  const a = yield* makeFakeBackend
  const b = yield* makeFakeBackend
  // A client of the pool's own, closed before the fakes are: a read a
  // deadline cuts short can leave a socket the fake's server would wait for.
  const base = Context.get(yield* Layer.build(NodeHttpClient.layerUndici), HttpClient.HttpClient)
  const down = yield* Ref.make(HashSet.empty<string>())
  const gets = yield* SubscriptionRef.make<ReadonlyArray<string>>([])
  const held = yield* Ref.make(Option.none<string>())
  const release = yield* Latch.make(false)
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      if (request.method === "GET") {
        yield* SubscriptionRef.update(gets, (urls) => [...urls, request.url])
      }
      if (Option.exists(yield* Ref.get(held), (origin) => String.startsWith(request.url, origin))) {
        yield* release.await
      }
      const refused = HashSet.some(yield* Ref.get(down), (origin) => String.startsWith(request.url, origin))
      return refused
        ? yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connect ECONNREFUSED" })
          })
        : yield* base.execute(request)
    })
  )
  const context = yield* Layer.build(
    ComfyBackends.layerDynamic({}, { healthCheckInterval: false, initialProbe: false }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, http))
    )
  )
  const backends = Context.get(context, ComfyBackends.ComfyBackends)
  return {
    a,
    b,
    context,
    backends,
    dynamic: Context.get(context, ComfyBackends.DynamicComfyBackends),
    setDown: (url: URL, isDown: boolean) =>
      Ref.update(down, (origins) =>
        isDown ? HashSet.add(origins, originOf(url)) : HashSet.remove(origins, originOf(url))
      ),
    // Refuses the requests for `path` alone.
    refuse: (url: URL, path: string) => Ref.update(down, (origins) => HashSet.add(origins, `${originOf(url)}${path}`)),
    // Keeps every request to `url` from going out until `letGo`.
    hold: (url: URL) => Ref.set(held, Option.some(originOf(url))),
    letGo: release.open,
    getsOf: (url: URL, path: string) => Effect.map(SubscriptionRef.get(gets), (urls) => countOf(urls, url, path)),
    // Waits, without moving the clock, until `count` GET requests for `path` went to `url`.
    untilGets: (url: URL, path: string, count: number) =>
      Effect.asVoid(
        Stream.runHead(Stream.filter(SubscriptionRef.changes(gets), (urls) => countOf(urls, url, path) >= count))
      ),
    // Waits, without moving the clock, until backend `id`'s snapshot is as `holds` says.
    untilSnapshot: (id: PoolSchema.BackendId, holds: (snapshot: PoolSchema.BackendSnapshot) => boolean) =>
      Effect.asVoid(
        Stream.runHead(
          Stream.filter(backends.changes, (snapshots) =>
            Array.some(snapshots, (snapshot) => snapshot.id === id && holds(snapshot))
          )
        )
      )
  }
})

// Waits until a WebSocket is open to `fake`: from then on, what the fake
// sends every socket (a queue change) reaches the pool.
const listening = (fake: FakeComfy.Fake["Service"]) =>
  Effect.asVoid(Stream.runHead(Stream.filter(fake.clients, (clients) => clients.length > 0)))

const isDraining = (snapshot: PoolSchema.BackendSnapshot) => PoolSchema.BackendHealth.guards.Draining(snapshot.health)

// Yields, without moving the clock, until a sleep is due more than `millis`
// from now: the next check, set for after the deadline, which is due only once
// the first has ended. A check goes over HTTP, which ends outside the test
// clock's view, so this reads the clock's own record of what sleeps.
const untilSleepBeyond = (millis: number) =>
  Effect.gen(function* () {
    const due = TestClock.testClockWith((clock) =>
      Effect.sync(() => {
        const { timestamp, sleeps } = clock.stateUnsafe()
        return Array.some(sleeps, ([at]) => at > timestamp + millis)
      })
    )
    while (!(yield* due)) {
      yield* Effect.yieldNow
    }
  })

const expectError = <S extends Schema.Top>(schema: S, value: unknown): S["Type"] =>
  Schema.is(schema)(value) ? value : assert.fail(`unexpected error: ${Formatter.format(value)}`)

const healthOf = (backends: ComfyBackends.ComfyBackends["Service"], id: PoolSchema.BackendId) =>
  Effect.map(backends.snapshot(id), (snapshot) =>
    PoolSchema.BackendHealth.match(snapshot.health, {
      Unknown: () => "Unknown",
      Healthy: () => "Healthy",
      Degraded: () => "Degraded",
      Unhealthy: () => "Unhealthy",
      Draining: () => "Draining"
    })
  )

layer(NodeSocket.layerWebSocketConstructor)("PoolLifecycle", (it) => {
  it.effect("registers a backend draining, so the pool routes nothing to it until it is undrained", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* pool.dynamic.register(gpu0, { connection: { baseUrl: pool.a.baseUrl } }, { draining: true })
      assert.strictEqual(yield* healthOf(pool.backends, gpu0), "Draining")
      const none = yield* Effect.flip(Effect.scoped(pool.backends.acquireEligible()))
      assert.instanceOf(none, PoolError.NoAvailableBackend)

      // Registered again with the same connection, it keeps its state unless told.
      yield* pool.dynamic.register(gpu0, { connection: { baseUrl: pool.a.baseUrl }, weight: 2 })
      assert.strictEqual(yield* healthOf(pool.backends, gpu0), "Draining")
      yield* pool.backends.undrain(gpu0)
      assert.strictEqual(yield* Effect.scoped(pool.backends.acquireEligible()), gpu0)
      yield* pool.dynamic.register(gpu0, { connection: { baseUrl: pool.a.baseUrl }, weight: 3 }, { draining: true })
      assert.strictEqual(yield* healthOf(pool.backends, gpu0), "Draining")
    }).pipe(Effect.scoped)
  )

  it.effect("joins a backend once it is ready and warm, then routes to it", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* PoolLifecycle.join(
        gpu0,
        { connection: { baseUrl: pool.a.baseUrl } },
        { ready: { nodeClasses: ["KSampler", "SaveImage"] }, warmup: [workflow("KSampler")] }
      ).pipe(Effect.provide(pool.context))
      assert.deepStrictEqual(yield* pool.a.fake.submittedWorkflows, [workflow("KSampler")])
      assert.strictEqual(yield* healthOf(pool.backends, gpu0), "Healthy")
      // The capability cache the router reads is filled.
      const capabilities = HashMap.get(yield* pool.backends.capabilities, gpu0)
      assert.isTrue(Option.exists(capabilities, (classes) => HashSet.has(classes, "KSampler")))
      assert.strictEqual(yield* Effect.scoped(pool.backends.acquireEligible()), gpu0)
    }).pipe(Effect.scoped)
  )

  it.effect("waits for a backend still booting, then puts it in rotation healthy, its failed probes forgotten", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* pool.setDown(pool.b.baseUrl, true)
      const joining = yield* Effect.forkChild(
        PoolLifecycle.join(gpu1, { connection: { baseUrl: pool.b.baseUrl } }, { ready: { interval: "1 second" } }).pipe(
          Effect.provide(pool.context)
        )
      )
      yield* pool.untilSnapshot(gpu1, (snapshot) => isDraining(snapshot))
      // Probes that failed while it booted would keep it out of rotation.
      yield* pool.backends.probe(gpu1)
      yield* pool.backends.probe(gpu1)
      assert.strictEqual(yield* healthOf(pool.backends, gpu1), "Draining")
      const none = yield* Effect.flip(Effect.scoped(pool.backends.acquireEligible()))
      assert.instanceOf(none, PoolError.NoAvailableBackend)

      yield* pool.setDown(pool.b.baseUrl, false)
      // The next check is due within a second, or two if the first ended after the clock moved.
      yield* TestClock.adjust("1 second")
      yield* TestClock.adjust("1 second")
      yield* Fiber.join(joining)
      const snapshot = yield* pool.backends.snapshot(gpu1)
      assert.isTrue(PoolSchema.BackendHealth.guards.Healthy(snapshot.health))
      assert.strictEqual(yield* Effect.scoped(pool.backends.acquireEligible()), gpu1)
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the pool without a backend that is not ready in time", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* pool.setDown(pool.b.baseUrl, true)
      const joining = yield* Effect.forkChild(
        Effect.flip(
          PoolLifecycle.join(
            gpu1,
            { connection: { baseUrl: pool.b.baseUrl } },
            { ready: { timeout: "5 seconds" } }
          ).pipe(Effect.provide(pool.context))
        )
      )
      for (let second = 0; second < 5; second++) {
        yield* TestClock.adjust("1 second")
      }
      const error = expectError(PoolLifecycle.BackendNotReady, yield* Fiber.join(joining))
      assert.strictEqual(error.backendId, gpu1)
      assert.isTrue(Duration.Equivalence(error.timeout, Duration.seconds(5)))
      assert.isTrue(Predicate.isTagged(error.lastError?.reason, "ComfyUnreachable"))
      assert.strictEqual(
        error.message,
        `The ComfyUI backend "gpu-1" was not ready within 5s: ComfyUI could not be reached`
      )
      assert.deepStrictEqual(yield* pool.backends.ids, [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the pool without a backend whose join is interrupted", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* pool.setDown(pool.b.baseUrl, true)
      const joining = yield* Effect.forkChild(
        PoolLifecycle.join(gpu1, { connection: { baseUrl: pool.b.baseUrl } }).pipe(Effect.provide(pool.context))
      )
      yield* pool.untilGets(pool.b.baseUrl, "/api/object_info", 1)
      yield* Fiber.interrupt(joining)
      assert.deepStrictEqual(yield* pool.backends.ids, [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the pool without a backend whose join is interrupted as it is registered", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      const interrupting = ComfyBackends.DynamicComfyBackends.of({
        ...pool.dynamic,
        register: (id, spec, options) =>
          Effect.tap(pool.dynamic.register(id, spec, options), () =>
            Effect.withFiber((fiber) => Effect.sync(() => fiber.interruptUnsafe()))
          )
      })
      const joining = yield* Effect.forkChild(
        PoolLifecycle.join(gpu1, { connection: { baseUrl: pool.b.baseUrl } }).pipe(
          Effect.provideService(ComfyBackends.DynamicComfyBackends, interrupting),
          Effect.provide(pool.context)
        )
      )
      assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(joining)))
      assert.deepStrictEqual(yield* pool.backends.ids, [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves a backend registered anew alone when the join before it fails or ends", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* pool.setDown(pool.b.baseUrl, true)
      const older = yield* Effect.forkChild(
        PoolLifecycle.join(gpu1, { connection: { baseUrl: pool.b.baseUrl } }).pipe(Effect.provide(pool.context))
      )
      yield* pool.untilGets(pool.b.baseUrl, "/api/object_info", 1)
      yield* pool.dynamic.register(gpu1, { connection: { baseUrl: pool.a.baseUrl } })
      yield* Fiber.interrupt(older)
      assert.deepStrictEqual(yield* pool.backends.ids, [gpu1])

      const first = yield* pool.dynamic.register(gpu1, { connection: { baseUrl: pool.a.baseUrl } }, { draining: true })
      const second = yield* pool.dynamic.register(gpu1, { connection: { baseUrl: pool.a.baseUrl } }, { draining: true })
      assert.instanceOf(yield* Effect.flip(first.undrain), PoolError.UnknownBackend)
      assert.strictEqual(yield* healthOf(pool.backends, gpu1), "Draining")
      yield* first.deregister
      yield* second.undrain
      assert.strictEqual(yield* Effect.scoped(pool.backends.acquireEligible()), gpu1)
      yield* second.deregister
      assert.deepStrictEqual(yield* pool.backends.ids, [])
    }).pipe(Effect.scoped)
  )

  it.effect("drops what a server answers once its id names another", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* pool.dynamic.register(gpu0, { connection: { baseUrl: pool.a.baseUrl } })
      yield* pool.hold(pool.a.baseUrl)
      const probing = yield* Effect.forkChild(pool.backends.probe(gpu0))
      const asking = yield* Effect.forkChild(pool.backends.refreshCapabilities(gpu0))
      yield* pool.untilGets(pool.a.baseUrl, "/api/queue", 1)
      yield* pool.untilGets(pool.a.baseUrl, "/api/object_info", 1)
      const registering = yield* Effect.forkChild(
        pool.dynamic.register(gpu0, { connection: { baseUrl: pool.b.baseUrl } })
      )
      yield* pool.untilSnapshot(gpu0, (snapshot) => PoolSchema.BackendHealth.guards.Unknown(snapshot.health))
      yield* Effect.forEach(Array.range(1, 20), () => Effect.yieldNow, { discard: true })
      yield* pool.letGo
      yield* Fiber.join(probing)
      yield* Fiber.join(asking)
      yield* Fiber.join(registering)
      assert.strictEqual(yield* healthOf(pool.backends, gpu0), "Unknown")
      assert.isFalse(HashMap.has(yield* pool.backends.capabilities, gpu0))
    }).pipe(Effect.scoped)
  )

  it.effect("drops the node classes a pooled GetObjectInfo reads once its id names another", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      const client = Context.get(
        yield* Layer.build(
          ComfyPool.layerClient().pipe(Layer.provide(Layer.succeed(ComfyBackends.ComfyBackends, pool.backends)))
        ),
        ComfyPool.PoolClient
      )
      yield* pool.dynamic.register(gpu0, { connection: { baseUrl: pool.a.baseUrl } })
      yield* pool.hold(pool.a.baseUrl)
      const routed = yield* Effect.forkChild(client("GetObjectInfo", {}))
      const pinned = yield* Effect.forkChild(client("GetObjectInfo", {}).pipe(PoolRouting.withBackend(gpu0)))
      yield* pool.untilGets(pool.a.baseUrl, "/api/object_info", 2)
      const registering = yield* Effect.forkChild(
        pool.dynamic.register(gpu0, { connection: { baseUrl: pool.b.baseUrl } })
      )
      yield* Effect.forEach(Array.range(1, 20), () => Effect.yieldNow, { discard: true })
      yield* pool.letGo
      yield* Fiber.join(routed)
      yield* Fiber.join(pinned)
      yield* Fiber.join(registering)
      assert.isFalse(HashMap.has(yield* pool.backends.capabilities, gpu0))

      // What the server it names now answers is kept.
      yield* client("GetObjectInfo", {})
      assert.isTrue(HashMap.has(yield* pool.backends.capabilities, gpu0))
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the pool without a backend that lists its classes but fails its health probe", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* pool.refuse(pool.a.baseUrl, "/api/queue")
      const joining = yield* Effect.forkChild(
        Effect.flip(
          PoolLifecycle.join(
            gpu0,
            { connection: { baseUrl: pool.a.baseUrl } },
            { ready: { timeout: "1 minute", interval: "1 hour" } }
          ).pipe(Effect.provide(pool.context))
        )
      )
      yield* untilSleepBeyond(60_000)
      yield* TestClock.adjust("1 minute")
      const error = expectError(PoolLifecycle.BackendNotReady, yield* Fiber.join(joining))
      assert.isTrue(Predicate.isTagged(error.lastError?.reason, "ComfyUnreachable"))
      assert.deepStrictEqual(yield* pool.backends.ids, [])
    }).pipe(Effect.scoped)
  )

  it.effect("names the node classes a backend lacks, and leaves the pool without it", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      const joining = yield* Effect.forkChild(
        Effect.flip(
          PoolLifecycle.join(
            gpu0,
            { connection: { baseUrl: pool.a.baseUrl } },
            { ready: { timeout: "1 minute", interval: "1 hour", nodeClasses: ["KSampler", "SAM2Segment"] } }
          ).pipe(Effect.provide(pool.context))
        )
      )
      // One check before the deadline, and the next due after it.
      yield* untilSleepBeyond(60_000)
      yield* TestClock.adjust("1 minute")
      const error = expectError(PoolLifecycle.BackendNotReady, yield* Fiber.join(joining))
      assert.deepStrictEqual(error.missingNodeClasses, ["SAM2Segment"])
      assert.isUndefined(error.lastError)
      assert.deepStrictEqual(yield* pool.backends.ids, [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the pool without a backend whose warm-up fails", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      const error = yield* Effect.flip(
        PoolLifecycle.join(gpu0, { connection: { baseUrl: pool.a.baseUrl } }, { warmup: [workflow("Fails")] }).pipe(
          Effect.provide(pool.context)
        )
      )
      assert.instanceOf(error, ComfyError.RunFailed)
      assert.deepStrictEqual(yield* pool.backends.ids, [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves once no pooled call holds the backend and its queue is empty", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* PoolLifecycle.join(gpu0, { connection: { baseUrl: pool.a.baseUrl } }).pipe(Effect.provide(pool.context))
      yield* PoolLifecycle.join(gpu1, { connection: { baseUrl: pool.b.baseUrl } }).pipe(Effect.provide(pool.context))
      // A pooled call holds gpu-0, and a prompt runs on it.
      const call = yield* Scope.make()
      yield* Scope.provide(pool.backends.reserve(gpu0), call)
      yield* Effect.scoped(
        Effect.flatMap(pool.backends.get(gpu0), (handle) =>
          handle.procedures.QueuePrompt({ workflow: workflow("Busy") })
        )
      )
      const left = yield* Ref.make(false)
      const leaving = yield* Effect.forkChild(
        Effect.andThen(PoolLifecycle.leave(gpu0, { timeout: "1 hour" }), Ref.set(left, true)).pipe(
          Effect.provide(pool.context)
        )
      )
      yield* pool.untilSnapshot(gpu0, (snapshot) => isDraining(snapshot))
      // New pooled work goes to the other backend.
      assert.strictEqual(yield* Effect.scoped(pool.backends.acquireEligible()), gpu1)

      yield* Scope.close(call, Exit.void)
      assert.isFalse(yield* Ref.get(left))
      yield* pool.a.fake.release
      yield* Fiber.join(leaving)
      assert.deepStrictEqual(yield* pool.backends.ids, [gpu1])
    }).pipe(Effect.scoped)
  )

  it.effect("fails with BackendNotIdle while a pooled call holds the backend, which stays draining", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* PoolLifecycle.join(gpu0, { connection: { baseUrl: pool.a.baseUrl } }).pipe(Effect.provide(pool.context))
      yield* pool.backends.reserve(gpu0)
      const draining = yield* Effect.forkChild(
        Effect.flip(PoolLifecycle.leave(gpu0, { timeout: "10 seconds" }).pipe(Effect.provide(pool.context)))
      )
      for (let second = 0; second < 10; second++) {
        yield* TestClock.adjust("1 second")
      }
      const error = expectError(PoolLifecycle.BackendNotIdle, yield* Fiber.join(draining))
      assert.strictEqual(error.inFlight, 1)
      assert.strictEqual(
        error.message,
        `The ComfyUI backend "gpu-0" was not idle within 10s: 1 pooled calls in progress`
      )
      assert.deepStrictEqual(yield* pool.backends.ids, [gpu0])
      assert.strictEqual(yield* healthOf(pool.backends, gpu0), "Draining")
    }).pipe(Effect.scoped)
  )

  it.effect("fails with BackendNotIdle and the queue as it last read it while the backend runs a prompt", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      yield* PoolLifecycle.join(gpu0, { connection: { baseUrl: pool.a.baseUrl } }).pipe(Effect.provide(pool.context))
      const { promptId } = yield* Effect.scoped(
        Effect.flatMap(pool.backends.get(gpu0), (handle) =>
          handle.procedures.QueuePrompt({ workflow: workflow("Busy") })
        )
      )
      const reads = yield* pool.getsOf(pool.a.baseUrl, "/api/queue")
      // Less than `checkAfter`, so no read of the queue is due before the deadline.
      const draining = yield* Effect.forkChild(
        Effect.flip(PoolLifecycle.drainWhenIdle(gpu0, { timeout: "4 seconds" }).pipe(Effect.provide(pool.context)))
      )
      yield* pool.untilGets(pool.a.baseUrl, "/api/queue", reads + 1)
      yield* listening(pool.a.fake)
      // A change to the queue makes the drain read it again, once it has the first read.
      yield* Effect.scoped(
        Effect.flatMap(pool.backends.get(gpu0), (handle) =>
          handle.procedures.QueuePrompt({ workflow: workflow("Waits") })
        )
      )
      yield* pool.untilGets(pool.a.baseUrl, "/api/queue", reads + 2)
      yield* TestClock.adjust("4 seconds")
      const error = expectError(PoolLifecycle.BackendNotIdle, yield* Fiber.join(draining))
      assert.strictEqual(error.inFlight, 0)
      assert.deepStrictEqual(
        Array.map(error.queue?.running ?? [], (entry) => entry.promptId),
        [promptId]
      )
      assert.strictEqual(yield* healthOf(pool.backends, gpu0), "Draining")
    }).pipe(Effect.scoped)
  )

  it.effect("fails with UnknownBackend for a backend the pool does not have", () =>
    Effect.gen(function* () {
      const pool = yield* makePool
      const errors = yield* Effect.all([
        Effect.flip(PoolLifecycle.waitUntilReady(gpu0)),
        Effect.flip(PoolLifecycle.warmup(gpu0, [workflow("KSampler")])),
        Effect.flip(PoolLifecycle.drainWhenIdle(gpu0)),
        Effect.flip(PoolLifecycle.leave(gpu0))
      ]).pipe(Effect.provide(pool.context))
      for (const error of errors) {
        assert.instanceOf(error, PoolError.UnknownBackend)
      }
    }).pipe(Effect.scoped)
  )
})
