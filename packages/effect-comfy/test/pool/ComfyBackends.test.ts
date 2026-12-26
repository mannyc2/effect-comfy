import { assert, layer } from "@effect/vitest"
import { Array, Cause, Context, Duration, Effect, Exit, Fiber, Latch, Layer, Schema, type Scope, Stream } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { ComfyConnection, type ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, PoolError, PoolSchema } from "../../src/pool/index.ts"
import { down, up } from "../network.ts"
import { gpu0, gpu1, nameOf, openFake, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"

const connection = { baseUrl: new URL("http://127.0.0.1:8188") }

/** What a pool that cannot be built dies with. */
const defectOf = <A, E, R>(pool: Layer.Layer<A, E, R>) =>
  Effect.map(Effect.exit(Layer.build(pool)), (exit) => (Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined))

const encodeSnapshots = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(Schema.Array(PoolSchema.BackendSnapshot)))
)

layer(Platform)("ComfyBackends", (test) => {
  test.effect.each<
    readonly [
      what: string,
      option: string,
      backends: Readonly<Record<string, ComfyBackends.BackendSpec>>,
      options?: ComfyBackends.PoolOptions
    ]
  >([
    ["no backend", "backends", {}],
    ["an id with capitals", 'backends["UPPER-BAD"]', { "UPPER-BAD": { connection } }],
    ["an id that is a path", 'backends["../escape"]', { "../escape": { connection } }],
    ["a weight of nothing", 'backends["gpu-0"].weight', { "gpu-0": { connection, weight: 0 } }],
    ["a weight below nothing", 'backends["gpu-0"].weight', { "gpu-0": { connection, weight: -2 } }],
    ["a weight without end", 'backends["gpu-0"].weight', { "gpu-0": { connection, weight: Infinity } }],
    ["a cap of nothing", 'backends["gpu-0"].maxQueueDepth', { "gpu-0": { connection, maxQueueDepth: 0 } }],
    ["a cap of half a prompt", 'backends["gpu-0"].maxQueueDepth', { "gpu-0": { connection, maxQueueDepth: 1.5 } }],
    ["a tag with a space", 'backends["gpu-0"].tags', { "gpu-0": { connection, tags: ["INVALID UPPER"] } }],
    ["no time between checks", "healthCheckInterval", { "gpu-0": { connection } }, { healthCheckInterval: 0 }],
    [
      "checks that never come",
      "healthCheckInterval",
      { "gpu-0": { connection } },
      { healthCheckInterval: Duration.infinity }
    ],
    ["no time for a check", "healthCheckTimeout", { "gpu-0": { connection } }, { healthCheckTimeout: 0 }],
    ["no failed check allowed", "unhealthyThreshold", { "gpu-0": { connection } }, { unhealthyThreshold: 0 }],
    ["an idle time below nothing", "idleTimeToLive", { "gpu-0": { connection } }, { idleTimeToLive: -1 }]
  ])("cannot be made with %s", ([, option, backends, options]) =>
    Effect.gen(function* () {
      const defect = yield* defectOf(ComfyBackends.layer(backends, options))
      assert.instanceOf(defect, ComfyConnection.InvalidOption)
      assert.strictEqual(defect.option, option)
    })
  )

  test.effect("gives each backend a connection and files of its own", () =>
    Effect.gen(function* () {
      const { backends, specs } = yield* openPool([{ tags: ["flux", "flux"] }, { tags: ["sdxl"] }])
      const first = yield* backends.get(gpu0)
      const second = yield* backends.get(gpu1)
      assert.notStrictEqual(first.connection.clientId, second.connection.clientId)
      assert.deepStrictEqual(
        [first.connection.baseUrl.href, second.connection.baseUrl.href],
        Array.map(specs, (spec) => spec.connection.baseUrl.href)
      )
      const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
      const uploaded = yield* first.procedures.UploadImage({ image, filename: "only-on-0.png" })
      assert.deepStrictEqual(yield* first.procedures.GetImage(uploaded), image)
      assert.strictEqual((yield* Effect.flip(second.procedures.GetImage(uploaded))).status, 404)
      assert.deepStrictEqual(
        Array.map(yield* backends.snapshots, ({ id, tags }): readonly [string, ReadonlyArray<string>] => [id, tags]),
        [
          [gpu0, ["flux"]],
          [gpu1, ["sdxl"]]
        ]
      )
    })
  )

  test.effect("knows its own backends alone", () =>
    Effect.gen(function* () {
      const { backends, dynamic } = yield* openPool([{}])
      const nope = PoolSchema.BackendId.make("nope")
      const calls: ReadonlyArray<
        Effect.Effect<
          unknown,
          PoolError.UnknownBackend | PoolError.NoAvailableBackend | ComfyError.ComfyRequestError,
          Scope.Scope
        >
      > = [
        backends.get(nope),
        backends.reserve(nope),
        backends.snapshot(nope),
        backends.drain(nope),
        backends.undrain(nope),
        backends.probe(nope),
        backends.invalidate(nope),
        backends.resetCircuit(nope),
        backends.refreshCapabilities(nope),
        dynamic.update(nope, { connection }),
        dynamic.deregister(nope)
      ]
      const refused = yield* Effect.forEach(calls, (call) => Effect.flip(Effect.asVoid(call)))
      assert.deepStrictEqual(
        refused,
        Array.replicate(new PoolError.UnknownBackend({ backendId: "nope" }), refused.length)
      )
      assert.isFalse(yield* backends.has(nope))
      assert.deepStrictEqual(yield* backends.ids, [gpu0])
    })
  )

  test.effect("takes the backend with the tags asked for", () =>
    Effect.gen(function* () {
      const { backends } = yield* openPool([{ tags: ["flux"] }, { tags: ["flux", "big"] }])
      const taken = (...requiredTags: ReadonlyArray<string>) =>
        Effect.scoped(backends.acquireEligible({ requiredTags }))
      assert.strictEqual(yield* taken("big"), gpu1)
      assert.strictEqual(yield* taken("flux", "big"), gpu1)
      assert.deepStrictEqual(
        (yield* Effect.flip(taken("flux", "small"))).reason,
        PoolError.NoBackendReason.cases.NoMatchingTags.make({ requiredTags: ["flux", "small"] })
      )
    })
  )

  test.effect("sends a draining backend no new work, and lets what runs there finish", () =>
    Effect.gen(function* () {
      const { backends, fakes } = yield* openPool([{}, {}])
      const { connection: before, procedures } = yield* backends.get(gpu0)
      const started = yield* Latch.make(false)
      const run = yield* Effect.forkScoped(
        Stream.runCollect(
          Stream.tap(
            procedures.Run({
              workflow: {
                "1": { class_type: "Busy", inputs: {} },
                "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
              }
            }),
            (event) => (ComfySchema.RunEvent.guards.Started(event) ? started.open : Effect.void)
          )
        )
      )
      yield* started.await
      yield* backends.drain(gpu0)
      yield* backends.invalidate(gpu0)
      const picked = yield* Effect.scoped(Effect.replicateEffect(backends.acquireEligible(), 3))
      assert.deepStrictEqual(picked, [gpu1, gpu1, gpu1])
      yield* Effect.forEach(fakes, ({ release }) => release)
      assert.isTrue(Array.some(yield* Fiber.join(run), (event) => ComfySchema.RunEvent.guards.Succeeded(event)))

      yield* backends.undrain(gpu0)
      assert.notStrictEqual(nameOf((yield* backends.snapshot(gpu0)).health), "Draining")
      assert.notStrictEqual((yield* backends.get(gpu0)).connection.clientId, before.clientId)
    })
  )

  test.effect("lets what runs on a backend finish, though it has left the pool", () =>
    Effect.gen(function* () {
      const { dynamic, fakes, pool, until } = yield* openPool([{}])
      const run = yield* Effect.forkScoped(Stream.runCollect(pool("Run", { workflow: workflow("Busy") })))
      yield* until(gpu0, ({ queueRunning }) => queueRunning === 1)
      yield* dynamic.deregister(gpu0)
      yield* Effect.forEach(fakes, ({ release }) => release)
      assert.isTrue(Array.some(yield* Fiber.join(run), (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
    })
  )

  test.effect("keeps what it knows of a backend while its server stays the same, and of a new one nothing", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{ maxQueueDepth: 2, tags: ["big"] }], {
        breaker: { tripPolicy: CircuitBreaker.consecutive(1), openDuration: "1 hour" }
      })
      const { backends, dynamic, reach } = opened
      const [spec] = opened.specs
      assert.isDefined(spec)
      const known = Effect.map(backends.snapshot(gpu0), ({ circuit, health, maxQueueDepth, tags, weight }) => ({
        circuit,
        health: nameOf(health),
        maxQueueDepth,
        tags,
        weight
      }))
      yield* backends.probe(gpu0)
      const { connection: server } = spec
      yield* dynamic.update(gpu0, { connection: server, weight: 3, tags: ["fast"] })
      const tags = [PoolSchema.BackendTag.make("fast")]
      const changed = { circuit: "Closed", health: "Healthy", maxQueueDepth: undefined, tags, weight: 3 } as const
      assert.deepStrictEqual(yield* known, changed)

      yield* reach(gpu0, down)
      yield* backends.probe(gpu0)
      assert.deepStrictEqual(yield* known, { ...changed, circuit: "Open", health: "Unhealthy" })
      yield* dynamic.deregister(gpu0)
      yield* dynamic.register(gpu0, { connection: server })
      yield* reach(gpu0, up)
      yield* backends.probe(gpu0)
      assert.deepStrictEqual(yield* known, { ...changed, tags: [], weight: 1 })
    })
  )

  test.effect("says nothing of where a backend is", () =>
    Effect.gen(function* () {
      const { backends, specs } = yield* openPool([{ connection: { headers: { authorization: "Bearer s3cret" } } }])
      yield* backends.probe(gpu0)
      const json = yield* Effect.flatMap(backends.snapshots, (snapshots) => encodeSnapshots(snapshots))
      assert.include(json, "gpu-0")
      yield* Effect.forEach(specs, (spec) => Effect.sync(() => assert.notInclude(json, spec.connection.baseUrl.host)))
      assert.notInclude(json, "s3cret")
    })
  )

  test.effect.each<readonly [name: string, id: string | undefined]>([
    ["default", undefined],
    ["single-gpu", "single-gpu"]
  ])("makes a pool of one connection, called %s", ([name, id]) =>
    Effect.gen(function* () {
      const one = yield* openFake()
      const context = yield* Layer.build(
        ComfyBackends.layerFromConnection(id === undefined ? undefined : { id }).pipe(
          Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, one.connection))
        )
      )
      const { get, ids } = Context.get(context, ComfyBackends.ComfyBackends)
      const only = PoolSchema.BackendId.make(name)
      assert.deepStrictEqual(yield* ids, [only])
      assert.strictEqual((yield* get(only)).connection.clientId, one.connection.clientId)
    })
  )

  test.effect("cannot make a pool of one connection under an id that is none", () =>
    Effect.gen(function* () {
      const one = yield* openFake()
      const defect = yield* defectOf(
        ComfyBackends.layerFromConnection({ id: "UPPER-BAD" }).pipe(
          Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, one.connection))
        )
      )
      assert.instanceOf(defect, ComfyConnection.InvalidOption)
    })
  )

  test.effect.each<
    readonly [
      what: string,
      before: Omit<ComfyConnection.Options, "baseUrl">,
      after: Omit<ComfyConnection.Options, "baseUrl">,
      keeps: boolean
    ]
  >([
    ["nothing", {}, {}, true],
    ["how a time is written", { probeAfter: "30 seconds" }, { probeAfter: Duration.seconds(30) }, true],
    ["a time", { probeAfter: "10 seconds" }, { probeAfter: "30 seconds" }, false],
    ["checks turned off twice", { probeAfter: false }, { probeAfter: false }, true],
    ["checks turned off", {}, { probeAfter: false }, false],
    ["checks turned on", { probeAfter: false }, { probeAfter: "30 seconds" }, false],
    ["no headers for none", {}, { headers: {} }, true],
    [
      "how headers are written",
      { headers: { Authorization: "Bearer a", "X-Team": "art" } },
      {
        headers: [
          ["x-team", "art"],
          ["authorization", "Bearer a"]
        ]
      },
      true
    ],
    ["a credential", { headers: { authorization: "Bearer a" } }, { headers: { authorization: "Bearer b" } }, false],
    ["a credential where none was", {}, { headers: { authorization: "Bearer a" } }, false]
  ])("connects anew when an update changes the connection, not for %s", ([, before, after, keeps]) =>
    Effect.gen(function* () {
      const { backends, dynamic, specs } = yield* openPool([{ connection: before }])
      const clientId = Effect.scoped(Effect.map(backends.get(gpu0), (handle) => handle.connection.clientId))
      const first = yield* clientId
      yield* Effect.forEach(specs, (spec) =>
        dynamic.update(gpu0, { connection: { baseUrl: spec.connection.baseUrl, ...after }, weight: 3 })
      )
      assert.strictEqual((yield* backends.snapshot(gpu0)).weight, 3)
      assert.strictEqual((yield* clientId) === first, keeps)
    })
  )
})
