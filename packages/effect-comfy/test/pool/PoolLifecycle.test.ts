import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Exit, Fiber, HashMap, HashSet, Latch, Option, Ref, Scope } from "effect"
import { TestClock } from "effect/testing"
import type { ComfyError } from "../../src/index.ts"
import { ComfyBackends, PoolError, PoolLifecycle, PoolRouting } from "../../src/pool/index.ts"
import { down, type Network, passes, passesAfter, refused, up } from "../network.ts"
import { type Gpu, gpu0, gpu1, nameOf, openPool } from "../pools.ts"
import { untyped } from "../untyped.ts"

const Platform = NodeSocket.layerWebSocketConstructor

const workflow = (classType: string) => ({
  "3": { class_type: classType, inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

/** ComfyUIs that are not in the pool yet. */
const openEmptyPool = Effect.fnUntraced(function* (gpus: ReadonlyArray<Gpu>) {
  const opened = yield* openPool(gpus)
  yield* Effect.forEach(yield* opened.backends.ids, (id) => opened.dynamic.deregister(id))
  return opened
})

type Pool = Effect.Success<ReturnType<typeof openPool>>

const healthOf = ({ backends }: Pool, id = gpu0) => Effect.map(backends.snapshot(id), ({ health }) => nameOf(health))

const pick = ({ backends }: Pool) => Effect.scoped(backends.acquireEligible())

/** Lets time pass until `effect` is done. */
const inTime = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(effect, Effect.forever(TestClock.adjust("1 second")))

type BusyError =
  | ComfyError.ComfyRequestError
  | ComfyError.PromptValidationError
  | PoolError.NoAvailableBackend
  | PoolError.UnknownBackend

const withoutItsQueue: Network = { ...up, http: ({ path }) => (path === "/api/queue" ? refused : passes) }

layer(Platform)("A backend that joins a pool", (test) => {
  test.effect("takes no work while it is registered as draining", () =>
    Effect.gen(function* () {
      const opened = yield* openEmptyPool([{}])
      const spec = opened.specs[0]!
      yield* opened.dynamic.register(gpu0, spec, { draining: true })
      assert.strictEqual(yield* healthOf(opened), "Draining")
      assert.instanceOf(yield* Effect.flip(pick(opened)), PoolError.NoAvailableBackend)
      // Registered again with the same connection, it keeps its state unless told.
      yield* opened.dynamic.register(gpu0, { ...spec, weight: 2 })
      assert.strictEqual(yield* healthOf(opened), "Draining")
      yield* opened.backends.undrain(gpu0)
      assert.strictEqual(yield* pick(opened), gpu0)
      yield* opened.dynamic.register(gpu0, { ...spec, weight: 3 }, { draining: true })
      assert.strictEqual(yield* healthOf(opened), "Draining")
    })
  )

  test.effect("takes work once it is ready and warm, and the failed probes from before are forgotten", () =>
    Effect.gen(function* () {
      const opened = yield* openEmptyPool([{}])
      yield* opened.reach(gpu0, down)
      const joining = yield* Effect.forkChild(
        PoolLifecycle.join(gpu0, opened.specs[0]!, {
          ready: { nodeClasses: ["KSampler", "SaveImage"] },
          warmup: [workflow("KSampler")]
        }).pipe(Effect.provide(opened.context))
      )
      yield* opened.untilHealth(gpu0, "Draining")
      yield* Effect.replicateEffect(opened.backends.probe(gpu0), 3)
      assert.instanceOf(yield* Effect.flip(pick(opened)), PoolError.NoAvailableBackend)
      yield* opened.reach(gpu0, up)
      yield* inTime(Fiber.join(joining))
      assert.strictEqual(yield* healthOf(opened), "Healthy")
      assert.strictEqual(yield* pick(opened), gpu0)
      assert.deepStrictEqual(yield* opened.fakes[0]!.submittedWorkflows, [workflow("KSampler")])
      // What the router reads to know which nodes it has.
      const classes = HashMap.get(yield* opened.backends.capabilities, gpu0)
      assert.isTrue(Option.exists(classes, (known) => HashSet.has(known, "KSampler")))
    })
  )

  test.effect.each<readonly [when: string, network: Network, options: PoolLifecycle.JoinOptions, message: string]>([
    [
      "does not answer in time",
      down,
      { ready: { timeout: "5 seconds" } },
      `The ComfyUI backend "gpu-0" was not ready within 5s: ComfyUI could not be reached`
    ],
    [
      "lists its nodes, but not its queue",
      withoutItsQueue,
      { ready: { timeout: "1 minute" } },
      `The ComfyUI backend "gpu-0" was not ready within 1m: ComfyUI could not be reached`
    ],
    [
      "lacks a node",
      up,
      { ready: { timeout: "1 minute", nodeClasses: ["KSampler", "SAM2Segment"] } },
      `The ComfyUI backend "gpu-0" answered without the node classes SAM2Segment within 1m`
    ],
    ["fails its warm-up", up, { warmup: [workflow("Fails")] }, "CUDA out of memory"],
    [
      "is to warm up with something else than a workflow",
      up,
      { warmup: [untyped("a fox")] },
      "This is not a ComfyUI workflow. Save one from ComfyUI with File > Save, or export it with File > Export (API)."
    ]
  ])("is not left in the pool when it %s", ([, network, options, message]) =>
    Effect.gen(function* () {
      const opened = yield* openEmptyPool([{}])
      yield* opened.reach(gpu0, network)
      const join = PoolLifecycle.join(gpu0, opened.specs[0]!, options).pipe(Effect.provide(opened.context))
      const error = yield* inTime(Effect.flip(join))
      assert.strictEqual(error.message, message)
      assert.deepStrictEqual(yield* opened.backends.ids, [])
    })
  )

  test.effect("is not left in the pool when its join is interrupted, at whatever step", () =>
    Effect.gen(function* () {
      const opened = yield* openEmptyPool([{}])
      const spec = opened.specs[0]!
      const asked = yield* Latch.make(false)
      yield* opened.reach(gpu0, { ...up, http: passesAfter(Effect.andThen(asked.open, Effect.never)) })
      const waiting = yield* Effect.forkChild(PoolLifecycle.join(gpu0, spec).pipe(Effect.provide(opened.context)))
      yield* asked.await
      yield* Fiber.interrupt(waiting)
      assert.deepStrictEqual(yield* opened.backends.ids, [])

      const interrupting = ComfyBackends.DynamicComfyBackends.of({
        ...opened.dynamic,
        register: (...args) =>
          Effect.tap(opened.dynamic.register(...args), () =>
            Effect.withFiber((fiber) => Effect.sync(() => fiber.interruptUnsafe()))
          )
      })
      const registering = yield* Effect.forkChild(
        PoolLifecycle.join(gpu0, spec).pipe(
          Effect.provideService(ComfyBackends.DynamicComfyBackends, interrupting),
          Effect.provide(opened.context)
        )
      )
      assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(registering)))
      assert.deepStrictEqual(yield* opened.backends.ids, [])
    })
  )
})

layer(Platform)("A backend that leaves a pool", (test) => {
  test.effect("goes once no call holds it and its queue is empty, and gets nothing new meanwhile", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const call = yield* Scope.make()
      yield* Scope.provide(opened.backends.reserve(gpu0), call)
      yield* opened.on(gpu0, ({ QueuePrompt }) => QueuePrompt({ workflow: workflow("Busy") }))
      const hasLeft = yield* Ref.make(false)
      const leaving = yield* Effect.forkChild(
        Effect.andThen(PoolLifecycle.leave(gpu0), Ref.set(hasLeft, true)).pipe(Effect.provide(opened.context))
      )
      yield* opened.untilHealth(gpu0, "Draining")
      assert.strictEqual(yield* pick(opened), gpu1)
      yield* Scope.close(call, Exit.void)
      yield* Effect.replicateEffect(Effect.yieldNow, 100)
      assert.isFalse(yield* Ref.get(hasLeft))
      yield* opened.fakes[0]!.release
      yield* Fiber.join(leaving)
      assert.deepStrictEqual(yield* opened.backends.ids, [gpu1])
    })
  )

  test.effect.each<
    readonly [what: string, keepBusy: (opened: Pool) => Effect.Effect<void, BusyError, Scope.Scope>, message: string]
  >([
    [
      "a pooled call",
      ({ backends }) => backends.reserve(gpu0),
      `The ComfyUI backend "gpu-0" was not idle within 10s: 1 pooled calls in progress`
    ],
    [
      "a prompt",
      ({ on }) => Effect.asVoid(on(gpu0, ({ QueuePrompt }) => QueuePrompt({ workflow: workflow("Busy") }))),
      `The ComfyUI backend "gpu-0" was not idle within 10s (1 running, 0 pending)`
    ]
  ])("stays, draining, when %s keeps it busy for too long", ([, keepBusy, message]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}])
      yield* keepBusy(opened)
      const leave = PoolLifecycle.leave(gpu0, { timeout: "10 seconds" }).pipe(Effect.provide(opened.context))
      const error = yield* inTime(Effect.flip(leave))
      assert.instanceOf(error, PoolLifecycle.BackendNotIdle)
      assert.strictEqual(error.message, message)
      assert.strictEqual(yield* healthOf(opened), "Draining")
    })
  )

  test.effect("stays when it is put back while it is waited for", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}])
      yield* opened.on(gpu0, ({ QueuePrompt }) => QueuePrompt({ workflow: workflow("Busy") }))
      const leaving = yield* Effect.forkChild(
        Effect.flip(PoolLifecycle.leave(gpu0)).pipe(Effect.provide(opened.context))
      )
      yield* opened.untilHealth(gpu0, "Draining")
      yield* opened.backends.undrain(gpu0)
      const error = yield* Fiber.join(leaving)
      assert.instanceOf(error, PoolLifecycle.BackendNotIdle)
      assert.isTrue(error.undrained)
      assert.include(error.message, `The ComfyUI backend "gpu-0" was put back in rotation`)
      assert.strictEqual(yield* pick(opened), gpu0)
    })
  )

  test.effect.each([
    ["is still joining", { draining: true }, "Draining"],
    ["takes work already", { draining: false }, "Unknown"]
  ] as const)("does not take another machine with it that has its id by then and %s", ([, options, health]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* opened.dynamic.deregister(gpu1)
      const call = yield* Scope.make()
      yield* Scope.provide(opened.backends.reserve(gpu0), call)
      const leaving = yield* Effect.forkChild(
        Effect.exit(PoolLifecycle.leave(gpu0)).pipe(Effect.provide(opened.context))
      )
      yield* opened.untilHealth(gpu0, "Draining")
      yield* opened.dynamic.register(gpu0, opened.specs[1]!, options)
      yield* Scope.close(call, Exit.void)
      assert.isTrue(Exit.isFailure(yield* Fiber.join(leaving)))
      assert.strictEqual(yield* healthOf(opened), health)
    })
  )
})

layer(Platform)("A registration", (test) => {
  test.effect("acts on the backend it was given for, and on none that has its id later", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const { backends, dynamic, specs } = opened
      const initial = yield* dynamic.registration(gpu0)
      assert.isFalse(yield* initial.deregisterDrained)
      const first = yield* dynamic.register(gpu0, specs[1]!, { draining: true })
      const second = yield* dynamic.register(gpu0, specs[1]!, { draining: true })
      yield* initial.deregister
      yield* first.deregister
      assert.isFalse(yield* first.deregisterDrained)
      assert.instanceOf(yield* Effect.flip(first.undrain), PoolError.UnknownBackend)
      assert.strictEqual(yield* healthOf(opened), "Draining")
      // A change of its options leaves it the same backend.
      yield* dynamic.update(gpu0, specs[0]!)
      yield* second.undrain
      assert.isFalse(yield* second.deregisterDrained)
      yield* backends.drain(gpu0)
      assert.isTrue(yield* (yield* dynamic.registration(gpu0)).deregisterDrained)
      assert.deepStrictEqual(yield* backends.ids, [gpu1])
    })
  )

  test.effect("keeps what its server says to itself once the id names another", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const { backends, dynamic, pool, specs } = opened
      const letGo = yield* Latch.make(false)
      const asked = yield* Ref.make(0)
      const hold = Effect.andThen(
        Ref.update(asked, (count) => count + 1),
        letGo.await
      )
      yield* opened.reach(gpu0, { ...up, http: passesAfter(hold) })
      const asking = yield* Effect.forkChild(
        Effect.all(
          [
            backends.probe(gpu0),
            backends.refreshCapabilities(gpu0),
            PoolRouting.withBackend(pool("GetObjectInfo", {}), gpu0)
          ],
          { concurrency: 3 }
        )
      )
      // The probe asks for the queue and the stats, the others for the nodes.
      yield* Effect.repeat(Effect.andThen(Effect.yieldNow, Ref.get(asked)), { until: (count) => count === 4 })
      yield* dynamic.register(gpu0, specs[1]!)
      yield* letGo.open
      yield* Fiber.join(asking)
      assert.strictEqual(yield* healthOf(opened), "Unknown")
      assert.isFalse(HashMap.has(yield* backends.capabilities, gpu0))
      yield* PoolRouting.withBackend(pool("GetObjectInfo", {}), gpu0)
      assert.isTrue(HashMap.has(yield* backends.capabilities, gpu0))
    })
  )

  test.effect("is none for a backend the pool does not have", () =>
    Effect.gen(function* () {
      const { context } = yield* openEmptyPool([{}])
      const errors = yield* Effect.all([
        Effect.flip(PoolLifecycle.waitUntilReady(gpu0)),
        Effect.flip(PoolLifecycle.warmup(gpu0, [workflow("KSampler")])),
        Effect.flip(PoolLifecycle.drainWhenIdle(gpu0)),
        Effect.flip(PoolLifecycle.leave(gpu0))
      ]).pipe(Effect.provide(context))
      assert.deepStrictEqual<ReadonlyArray<unknown>>(
        errors,
        Array.replicate(new PoolError.UnknownBackend({ backendId: gpu0 }), 4)
      )
    })
  )
})
