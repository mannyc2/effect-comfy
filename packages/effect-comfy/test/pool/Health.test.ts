import { assert, layer } from "@effect/vitest"
import {
  Array,
  Deferred,
  Effect,
  Exit,
  HashMap,
  HashSet,
  Layer,
  MutableRef,
  Option,
  Predicate,
  Record,
  Ref,
  Schedule,
  Schema,
  Stream
} from "effect"
import { CircuitBreaker } from "effect/persistence"
import { TestClock } from "effect/testing"
import { ComfyError, ComfyRpcs } from "../../src/index.ts"
import { ComfyBackends, type PoolSchema, PromptDirectory } from "../../src/pool/index.ts"
import { listen } from "../listen.ts"
import { down, only, passes, proxyError, refused, type Route, signInPage, up } from "../network.ts"
import { gpu0, gpu1, nameOf, openPool, queueOf, Platform } from "../pools.ts"

const workflow = {
  "1": { class_type: "KSampler", inputs: { seed: 1 } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
}

const scenario = (classType: string) => ({ "1": { class_type: classType, inputs: {} } })
const isRequestError = Schema.is(ComfyError.ComfyRequestError)

const everyKeyOnce = Record.fromEntries(Array.map(ComfyRpcs.allReactivityKeys, (key) => [key, 1] as const))

/** A circuit that opens at the first failure, for a minute. */
const touchy = { tripPolicy: CircuitBreaker.consecutive(1), openDuration: "1 minute" } as const

/** A ComfyUI whose WebSocket gives up after two tries. */
const givesUp = { connection: { reconnect: Schedule.recurs(1) } }

/** A test in a program that has `services` around its pool and its calls. */
const within = <A, E, R, S>(services: Layer.Layer<S>, test: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Layer.build(services), (context) => Effect.provide(test, context))

layer(Platform)("The health of a pool's backends", (test) => {
  test.effect("is asked for as a backend joins, and every 15 seconds", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}], { healthCheckInterval: undefined, initialProbe: undefined, jitter: false })
      yield* opened.untilHealth(gpu0, "Healthy")
      const { comfyuiVersion, lastSeen, vramFree, vramTotal } = yield* opened.backends.snapshot(gpu0)
      assert.isDefined(comfyuiVersion)
      assert.isDefined(lastSeen)
      assert.isAbove(vramTotal ?? 0, 0)
      assert.isAbove(vramFree ?? 0, 0)

      // A failed check is a doubt, and a second one the answer.
      yield* opened.reach(gpu0, down)
      yield* TestClock.adjust("15 seconds")
      yield* opened.untilHealth(gpu0, "Degraded")
      yield* TestClock.adjust("15 seconds")
      yield* opened.untilHealth(gpu0, "Unhealthy")
      yield* opened.reach(gpu0, up)
      yield* TestClock.adjust("15 seconds")
      yield* opened.untilHealth(gpu0, "Healthy")
      assert.deepStrictEqual(yield* opened.healthChanges, [
        [gpu0, "Unknown", "Healthy"],
        [gpu0, "Healthy", "Degraded"],
        [gpu0, "Degraded", "Unhealthy"],
        [gpu0, "Unhealthy", "Healthy"]
      ])
    })
  )

  test.effect.each<readonly [how: string, answer: Effect.Effect<never>]>([
    ["breaks", Effect.die("The database is away")],
    ["does not answer", Effect.never]
  ])("goes on being asked for when the program's own prompt directory %s", ([, answer]) =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>()
      const { on, reach, untilHealth } = yield* openPool([{}], {
        healthCheckInterval: undefined,
        initialProbe: undefined,
        jitter: false,
        promptDirectory: Effect.map(PromptDirectory.memory(), (directory) => ({
          ...directory,
          get: () => Effect.andThen(Deferred.succeed(asked, undefined), answer)
        }))
      })
      yield* untilHealth(gpu0, "Healthy")
      yield* on(gpu0, ({ QueuePrompt }) => QueuePrompt({ workflow: scenario("Busy") }))
      yield* TestClock.adjust("15 seconds")
      yield* Deferred.await(asked)
      // As long as a check may take.
      yield* TestClock.adjust("5 seconds")
      yield* reach(gpu0, down)
      yield* TestClock.adjust("15 seconds")
      yield* untilHealth(gpu0, "Degraded")
    })
  )

  test.effect("reads the classes a backend has once, when asked to", () =>
    Effect.gen(function* () {
      const { backends, reach } = yield* openPool([{}], { probeCapabilities: true })
      const reads = MutableRef.make(0)
      yield* reach(gpu0, {
        ...up,
        http: ({ path }) => {
          MutableRef.update(reads, (count) => (path === "/api/object_info" ? count + 1 : count))
          return passes
        }
      })
      assert.isTrue(HashMap.isEmpty(yield* backends.capabilities))
      yield* backends.probe(gpu0)
      yield* backends.probe(gpu0)
      const classes = HashMap.get(yield* backends.capabilities, gpu0)
      assert.isTrue(Option.exists(classes, (names) => HashSet.has(names, "KSampler")))
      assert.strictEqual(MutableRef.get(reads), 1)
    })
  )

  test.effect("follows the queue of a backend with eagerConnect from the start", () =>
    Effect.gen(function* () {
      const { backends, fakes, until, untilHealth } = yield* openPool([{ eagerConnect: true }])
      yield* untilHealth(gpu0, "Healthy")
      // Another program's prompt.
      const { procedures } = yield* backends.get(gpu0)
      yield* procedures.QueuePrompt({ workflow: { "1": { class_type: "Waits", inputs: {} } } })
      yield* until(gpu0, (snapshot) => queueOf(snapshot) === 1)
      yield* Effect.forEach(fakes, ({ release }) => release)
      yield* until(gpu0, (snapshot) => queueOf(snapshot) === 0)
    })
  )

  test.effect.each<readonly [what: string, route: Route, circuit: PoolSchema.CircuitState | undefined]>([
    ["nothing listens", refused, "Open"],
    ["it answers 408", proxyError(408), "Open"],
    ["it answers 429", proxyError(429), "Open"],
    ["it answers 502", proxyError(502), "Open"],
    ["it answers 503", proxyError(503), "Open"],
    ["one of its handlers raised", proxyError(500), "Closed"],
    ["it lacks the file", proxyError(404), "Closed"],
    ["it refuses the call", proxyError(400), "Closed"],
    ["it answers with something else", signInPage, "Closed"]
  ])("has a circuit that is as three failed calls leave it when %s", ([, route, circuit]) =>
    Effect.gen(function* () {
      const { backends, pool, reach, until } = yield* openPool([{}], { circuitBreaker: {} })
      yield* reach(gpu0, { ...up, http: ({ path }) => (path === "/api/history" ? route : passes) })
      yield* Effect.replicateEffect(Effect.flip(pool("GetHistory", {})), 3)
      yield* reach(gpu0, up)
      yield* until(gpu0, (snapshot) => snapshot.circuit === circuit)
      const queued = yield* Effect.exit(pool("QueuePrompt", { workflow }))
      assert.strictEqual(Exit.isFailure(queued), circuit === "Open")
      // Health checks tell a ComfyUI that is down from one that failed a call.
      yield* backends.resetCircuit(gpu0)
      yield* pool("QueuePrompt", { workflow })
    })
  )

  test.effect("is not hurt by a video asked for as an image", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([{}], { circuitBreaker: {} })
      const clip = yield* pool("UploadImage", { image: new Uint8Array([0, 0, 0, 24]), filename: "clip.mp4" })
      const asPicture = Effect.flip(pool("GetImage", { ...clip, channel: "rgb" }))
      const failures = yield* Effect.replicateEffect(asPicture, 3)
      assert.deepStrictEqual(
        Array.map(failures, (failure) => Predicate.hasProperty(failure, "status") && failure.status),
        [500, 500, 500]
      )
      yield* pool("QueuePrompt", { workflow })
    })
  )

  test.effect("is not hurt by workflows that it refuses, or that fail", () =>
    Effect.gen(function* () {
      const { backends, pool } = yield* openPool([{}], { circuitBreaker: touchy })
      yield* backends.probe(gpu0)
      yield* Effect.flip(pool("QueuePrompt", { workflow: scenario("BadNode") }))
      yield* Effect.flip(Stream.runDrain(pool("Run", { workflow: scenario("Fails") })))
      const { circuit, health } = yield* backends.snapshot(gpu0)
      assert.deepStrictEqual([circuit, nameOf(health)], ["Closed", "Healthy"])
    })
  )

  test.effect("is not hurt when it does not say which classes it has", () =>
    Effect.gen(function* () {
      const { backends, reach } = yield* openPool([{}], { circuitBreaker: touchy, probeCapabilities: true })
      yield* reach(gpu0, { ...up, http: only("/api/object_info", refused) })
      yield* backends.probe(gpu0)
      yield* Effect.flip(backends.refreshCapabilities(gpu0))
      const { circuit, health } = yield* backends.snapshot(gpu0)
      assert.deepStrictEqual([circuit, nameOf(health)], ["Closed", "Healthy"])
    })
  )

  test.effect("is no matter of a circuit breaker that the program has for its other calls", () =>
    within(
      CircuitBreaker.layer(touchy).pipe(Layer.provide(CircuitBreaker.layerStoreMemory())),
      Effect.gen(function* () {
        const { backends, pool, reach } = yield* openPool([{}])
        yield* reach(gpu0, down)
        const failures = yield* Effect.replicateEffect(Effect.flip(pool("GetHistory", {})), 2)
        assert.isTrue(Array.every(failures, (failure) => isRequestError(failure)))
        assert.isUndefined((yield* backends.snapshot(gpu0)).circuit)
      })
    )
  )

  test.effect("has its circuit in the store around the pool, for a breaker of the program's own too", () =>
    within(
      CircuitBreaker.layerStoreMemory(),
      Effect.gen(function* () {
        const { pool, reach } = yield* openPool([{}], { circuitBreaker: touchy })
        const own = yield* CircuitBreaker.make(touchy)
        yield* reach(gpu0, down)
        yield* Effect.flip(pool("GetHistory", {}))
        const refusal = yield* Effect.flip(own.execute(Effect.void, { key: ComfyBackends.circuitKey(gpu0) }))
        assert.isTrue(Predicate.isTagged(refusal.reason, "CircuitOpen"))
      })
    )
  )

  test.effect("comes back with the first call that works once an open circuit has waited", () =>
    Effect.gen(function* () {
      const { backends, healthChanges, inCircuit, reach, until } = yield* openPool([{}], {
        circuitBreaker: touchy
      })
      yield* reach(gpu0, down)
      yield* backends.probe(gpu0)
      yield* until(gpu0, (snapshot) => snapshot.circuit === "Open" && nameOf(snapshot.health) === "Unhealthy")
      const { woken } = yield* listen(backends.reactivity, ComfyRpcs.allReactivityKeys)
      yield* reach(gpu0, up)
      yield* TestClock.adjust("1 minute")
      yield* until(gpu0, (snapshot) => snapshot.circuit === "HalfOpen" && nameOf(snapshot.health) === "Degraded")
      yield* inCircuit(gpu0, Effect.void)
      yield* until(gpu0, (snapshot) => snapshot.circuit === "Closed" && nameOf(snapshot.health) === "Healthy")
      // The queries read again, though no WebSocket connected.
      const refreshed = yield* Effect.repeat(woken, { until: (keys) => !Record.isEmptyRecord(keys) })
      assert.deepStrictEqual(refreshed, everyKeyOnce)
      assert.deepStrictEqual(yield* healthChanges, [
        [gpu0, "Unknown", "Unhealthy"],
        [gpu0, "Unhealthy", "Degraded"],
        [gpu0, "Degraded", "Healthy"]
      ])
    })
  )

  test.effect("is watched on though a hook that is told of it interrupts itself", () =>
    Effect.gen(function* () {
      const { backends, reach, until } = yield* openPool([{}], {
        circuitBreaker: touchy,
        hooks: { onBackendHealthChange: () => Effect.interrupt }
      })
      yield* reach(gpu0, down)
      yield* backends.probe(gpu0)
      yield* until(gpu0, ({ circuit }) => circuit === "Open")
      yield* TestClock.adjust("1 minute")
      yield* until(gpu0, ({ circuit }) => circuit === "HalfOpen")
    })
  )

  test.effect("comes back at once when its circuit is reset", () =>
    Effect.gen(function* () {
      const { backends, inCircuit, untilHealth } = yield* openPool([{}], { circuitBreaker: touchy })
      yield* backends.probe(gpu0)
      yield* Effect.flip(inCircuit(gpu0, Effect.fail("a call failed")))
      yield* untilHealth(gpu0, "Unhealthy")
      const { woken } = yield* listen(backends.reactivity, ComfyRpcs.allReactivityKeys)
      yield* backends.resetCircuit(gpu0)
      assert.strictEqual(nameOf((yield* backends.snapshot(gpu0)).health), "Healthy")
      assert.deepStrictEqual(yield* woken, everyKeyOnce)
    })
  )

  test.effect("comes back when ComfyUI answers again after its WebSocket gave up", () =>
    Effect.gen(function* () {
      const { backends, healthChanges, pool, reach, untilHealth } = yield* openPool([givesUp], {
        healthCheckInterval: "1 hour"
      })
      yield* reach(gpu0, { ...up, sockets: false })
      yield* pool("QueuePrompt", { workflow })
      yield* untilHealth(gpu0, "Unhealthy")
      // It answers over HTTP, and its WebSocket still does not open.
      yield* backends.probe(gpu0)
      assert.strictEqual(nameOf((yield* backends.snapshot(gpu0)).health), "Unhealthy")
      yield* reach(gpu0, up)
      yield* backends.probe(gpu0)
      yield* untilHealth(gpu0, "Healthy")
      yield* pool("QueuePrompt", { workflow })
      assert.deepStrictEqual(yield* healthChanges, [
        [gpu0, "Unknown", "Unhealthy"],
        [gpu0, "Unhealthy", "Healthy"]
      ])
    })
  )

  test.effect("is no reason to refuse calls once its WebSocket gave up, in a pool that does not check it", () =>
    Effect.gen(function* () {
      const { pool, reach, untilHealth } = yield* openPool([givesUp])
      yield* reach(gpu0, { ...up, sockets: false })
      yield* pool("QueuePrompt", { workflow })
      yield* untilHealth(gpu0, "Degraded")
      yield* reach(gpu0, up)
      yield* pool("QueuePrompt", { workflow })
      yield* untilHealth(gpu0, "Healthy")
    })
  )

  test.effect("is told of a backend that names another server once calls go to that one", () =>
    Effect.gen(function* () {
      const onChange = yield* Ref.make<Effect.Effect<void>>(Effect.void)
      const answered = yield* Ref.make<ReadonlyArray<boolean>>([])
      const { backends, dynamic, on, reach, specs } = yield* openPool([{}, {}], {
        hooks: { onBackendHealthChange: () => Effect.flatten(Ref.get(onChange)) }
      })
      yield* backends.probe(gpu0)
      yield* reach(gpu1, down)
      const ask = Effect.isSuccess(on(gpu0, ({ GetQueue }) => GetQueue(undefined)))
      yield* Ref.set(
        onChange,
        Effect.flatMap(ask, (isAnswered) => Ref.update(answered, (all) => Array.append(all, isAnswered)))
      )
      yield* dynamic.update(gpu0, specs[1]!)
      // The server that `gpu-0` names now is down.
      assert.deepStrictEqual(yield* Ref.get(answered), [false])
    })
  )
})
