/**
 * What `PoolHooks` are told of the calls a pool sends: the backend each is to
 * go to, a move to the next one, and, once, the backend that took it.
 * `host/Operations.test.ts` has the metrics made of it.
 */
import { assert, expectTypeOf, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Latch,
  Layer,
  Option,
  Record,
  Ref,
  Stream,
  String
} from "effect"
import { CircuitBreaker } from "effect/persistence"
import type { MultiHost } from "../../src/host/index.ts"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, ComfyPool, PoolHooks, PoolRouting, type PoolSchema } from "../../src/pool/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { openPoolHost, rpcOf } from "../hosts.ts"
import {
  answers,
  cutShort,
  inTime,
  type Network,
  only,
  passesAfter,
  proxyError,
  refused,
  signInPage,
  up
} from "../network.ts"
import { gpu0, gpu1, gpu2, openPool, Platform, type PoolSetup } from "../pools.ts"
import { workflow } from "../runs.ts"
import { keepingLog } from "../telemetry.ts"
import { bytesOf, queuedOn } from "../uploads.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

const photo = { filename: "photo.png", subfolder: "", type: "input" } as const

/** Calls that any backend can answer when another does not. */
const reads = {
  GetObjectInfo: ({ pool }: Pool) => Effect.asVoid(pool("GetObjectInfo", {})),
  ListWorkflows: ({ pool }: Pool) => Effect.asVoid(pool("ListWorkflows")),
  GetImage: ({ pool }: Pool) => Effect.asVoid(pool("GetImage", photo)),
  GetImageStream: ({ pool }: Pool) => Stream.runDrain(pool("GetImageStream", photo))
}

/** Calls that go on to another backend only when the first has surely not done them. */
const prompts = {
  QueuePrompt: ({ pool }: Pool) => Effect.asVoid(pool("QueuePrompt", { workflow: workflow("KSampler") })),
  Run: ({ pool }: Pool) => Stream.runDrain(pool("Run", { workflow: workflow("KSampler") }))
}

const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")
const template = ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img })

const calls = {
  ...reads,
  ...prompts,
  UploadImage: ({ pool }: Pool) => Effect.asVoid(pool("UploadImage", { image: bytesOf("new"), filename: "new.png" }))
}

const lackingNode = answers({ error: { type: "missing_node_type", message: "No KSampler" }, node_errors: {} }, 400)

/** A ComfyUI that answers nothing. Its WebSocket opens, as a run waits 10 seconds for one that does not. */
const mute: Network = { ...up, http: refused }

/** How the pool reaches `gpu-0` and `gpu-1`. */
const networks = {
  "both answer": [up, up],
  "the first does not": [mute, up],
  "neither does": [mute, mute],
  "the first lacks a node": [{ ...up, http: only("/api/prompt", lackingNode) }, up]
} satisfies Record<string, readonly [Network, Network]>

const routeOf = ({ backendId, candidates, pinned, procedure }: PoolHooks.RouteDecision) =>
  `${procedure} ${backendId} of ${Array.join(candidates, ",")}${pinned ? ", as it says" : ""}`

/** A pool of two that share their files and prefers `gpu-0`, unless it has a router, and all that its hooks were told, in order. */
const listening = Effect.fnUntraced(function* ({ hooks, ...setup }: PoolSetup = {}) {
  const told = yield* Ref.make<ReadonlyArray<string>>([])
  const note = (line: string) => Ref.update(told, (all) => Array.append(all, line))
  const opened = yield* openPool([{}, {}], {
    ...(setup.router === undefined ? { order: [gpu0, gpu1] } : {}),
    storage: "shared",
    ...setup,
    hooks: {
      onRouteDecision: (decision) => note(`to ${routeOf(decision)}`),
      onFailover: ({ from, procedure, promptId: id = "it", reason, to }) =>
        note(`${procedure} has ${id} go on from ${from} to ${to}: ${reason}`),
      onRouteSettled: (decision) => note(`by ${routeOf(decision)}`),
      ...hooks
    }
  })
  yield* Effect.forEach([gpu0, gpu1], (id) =>
    opened.on(id, ({ UploadImage }) => UploadImage({ image: bytesOf("a cat"), filename: photo.filename }))
  )
  return { opened, told: Ref.get(told) }
})

/**
 * What the hooks are told of a call that `tried` these backends, from the first
 * to the one that took it, and went on for this `reason`.
 */
const storyOf = (call: string, tried: Array.NonEmptyReadonlyArray<PoolSchema.BackendId>, reason = "") => [
  `to ${call} ${tried[0]} of gpu-0,gpu-1`,
  ...Array.map(
    Array.zip(tried, Array.drop(tried, 1)),
    ([from, to]) => `${call} has it go on from ${from} to ${to}: ${reason}`
  ),
  `by ${call} ${Array.lastNonEmpty(tried)} of gpu-0,gpu-1`
]

layer(Platform)("The hooks of a pool", (test) => {
  test.effect.each<
    readonly [
      call: keyof typeof calls,
      network: keyof typeof networks,
      tried: Array.NonEmptyReadonlyArray<PoolSchema.BackendId>,
      isDone: boolean,
      reason?: string
    ]
  >([
    ...Array.flatMap(Record.keys(reads), (call) => [
      [call, "both answer", [gpu0], true] as const,
      [call, "the first does not", [gpu0, gpu1], true, "ComfyUnreachable"] as const,
      [call, "neither does", [gpu0, gpu1], false, "ComfyUnreachable"] as const
    ]),
    ...Array.flatMap(Record.keys(prompts), (call) => [
      [call, "both answer", [gpu0], true] as const,
      [call, "the first lacks a node", [gpu0, gpu1], true, "PromptValidationError(missing_node_type)"] as const,
      // It may have the prompt all the same.
      [call, "the first does not", [gpu0], false] as const
    ]),
    ["UploadImage", "both answer", [gpu0], true]
  ])("are told where %s goes when %s: to %j", ([call, network, tried, isDone, reason]) =>
    Effect.gen(function* () {
      const { opened, told } = yield* listening()
      const [first, second] = networks[network]
      yield* opened.reach(gpu0, first)
      yield* opened.reach(gpu1, second)
      assert.strictEqual(yield* Effect.isSuccess(calls[call](opened)), isDone)
      assert.deepStrictEqual(yield* told, storyOf(call, tried, reason))
    })
  )

  // `host/Media`, `Copies` and `Assets.test.ts` have the other reasons.
  test.effect.each<readonly [reason: string, first: PoolSchema.BackendId, network: Network]>([
    ["ErrorStatus(503)", gpu0, { ...up, http: proxyError(503) }],
    ["InvalidAnswer", gpu0, { ...up, http: signInPage }],
    ["CircuitOpen", gpu0, mute],
    // It left the pool after the router had chosen it.
    ["UnknownBackend", gpu2, up]
  ])("are told why a read goes on: %s", ([reason, first, network]) =>
    Effect.gen(function* () {
      const { opened, told } = yield* listening({
        router: Effect.succeed({ route: () => Effect.succeed([first, gpu1]) }),
        circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1) }
      })
      yield* opened.reach(gpu0, network)
      yield* Effect.when(calls.GetObjectInfo(opened), Effect.succeed(reason === "CircuitOpen"))
      yield* calls.GetObjectInfo(opened)
      assert.include(yield* told, `GetObjectInfo has it go on from ${first} to gpu-1: ${reason}`)
    })
  )

  test.effect.each<
    readonly [
      reason: string,
      network: Network,
      send: (opened: Pool) => Effect.Effect<unknown, { readonly name: string }>
    ]
  >([
    [
      "PromptValidationError(missing_node_type)",
      networks["the first lacks a node"][0],
      ({ pool }) => pool("QueuePrompt", { workflow: workflow("KSampler"), promptId })
    ],
    [
      "UnknownNodeClass",
      { ...up, http: only("/api/object_info", answers({})) },
      ({ pool }) => Stream.runDrain(pool("RunTemplate", { source: template, promptId }))
    ]
  ])("are told which prompt goes on, when its caller gave it an id: %s", ([reason, network, send]) =>
    Effect.gen(function* () {
      const { opened, told } = yield* listening()
      yield* opened.reach(gpu0, network)
      yield* send(opened)
      const [, move] = yield* told
      assert.include(move, ` has ${promptId} go on from gpu-0 to gpu-1: ${reason}`)
    })
  )

  test.effect("are told of no move when a file breaks off that the caller has the start of", () =>
    Effect.gen(function* () {
      const { opened, told } = yield* listening()
      yield* opened.reach(gpu0, { ...up, http: only("/api/view", cutShort) })
      const read = yield* Ref.make("")
      const reading = Stream.runForEach(Stream.decodeText(opened.pool("GetImageStream", photo)), (text) =>
        Ref.update(read, (all) => all + text)
      )
      assert.instanceOf(yield* Effect.flip(reading), ComfyError.ComfyRequestError)
      assert.strictEqual(yield* Ref.get(read), "a ")
      assert.deepStrictEqual(yield* told, storyOf("GetImageStream", [gpu0]))
    })
  )

  test.effect.each([
    ["dies", Effect.die("broken")],
    ["interrupts itself", Effect.interrupt]
  ] as const)("keep no call from going on when one is told of the move and %s", ([, onFailover]) =>
    Effect.gen(function* () {
      const { opened, told } = yield* listening({ hooks: { onFailover: () => onFailover } })
      yield* opened.reach(gpu0, mute)
      yield* calls.GetObjectInfo(opened)
      assert.deepStrictEqual(yield* told, [
        "to GetObjectInfo gpu-0 of gpu-0,gpu-1",
        "by GetObjectInfo gpu-1 of gpu-0,gpu-1"
      ])
    })
  )

  test.effect.each([up, mute])("are told of a call to the backend that it names, whatever comes of it", (network) =>
    Effect.gen(function* () {
      const { opened, told } = yield* listening()
      yield* opened.reach(gpu1, network)
      const call = PoolRouting.withBackend(opened.pool("GetSystemStats"), gpu1)
      assert.strictEqual(yield* Effect.isSuccess(call), network === up)
      const route = "GetSystemStats gpu-1 of gpu-1, as it says"
      assert.deepStrictEqual(yield* told, [`to ${route}`, `by ${route}`])
    })
  )

  test.effect.each(Record.keys(prompts))("are told who may have a %s that was given up before the answer", (call) =>
    Effect.gen(function* () {
      const { opened, told } = yield* listening()
      const isAsked = yield* Deferred.make<void>()
      const never = passesAfter(Effect.andThen(Deferred.succeed(isAsked, undefined), Effect.never))
      yield* opened.reach(gpu0, { ...up, http: only("/api/prompt", never) })
      const waiting = yield* Effect.forkChild(calls[call](opened))
      yield* Deferred.await(isAsked)
      assert.deepStrictEqual(yield* told, Array.take(storyOf(call, [gpu0]), 1))
      yield* Fiber.interrupt(waiting)
      const all = yield* inTime(Effect.repeat(told, { until: (lines) => lines.length > 1 }))
      assert.deepStrictEqual(all, storyOf(call, [gpu0]))
    })
  )

  test.effect("are told who took a run once its prompt is queued, and no second time when it ends", () =>
    Effect.gen(function* () {
      const { opened, told } = yield* listening()
      const toldWhenQueued = opened.pool("Run", { workflow: workflow("Busy") }).pipe(
        Stream.filter((event) => ComfySchema.RunEvent.guards.Queued(event)),
        Stream.mapEffect(() => told),
        Stream.runHead
      )
      assert.deepStrictEqual(yield* toldWhenQueued, Option.some(storyOf("Run", [gpu0])))
      assert.deepStrictEqual(yield* told, storyOf("Run", [gpu0]))
    })
  )

  test.effect("are told who took a write once it holds its slot no more", () =>
    Effect.gen(function* () {
      const inFlight = yield* Deferred.make<ReadonlyArray<number>>()
      const backends = yield* Deferred.make<Pool["backends"]>()
      const onRouteSettled = () =>
        Deferred.await(backends).pipe(
          Effect.flatMap(({ snapshots }) => snapshots),
          Effect.flatMap((all) =>
            Deferred.succeed(
              inFlight,
              Array.map(all, (each) => each.inFlight)
            )
          )
        )
      const { opened } = yield* listening({ hooks: { onRouteSettled } })
      yield* Deferred.succeed(backends, opened.backends)
      yield* calls.UploadImage(opened)
      assert.deepStrictEqual(yield* Deferred.await(inFlight), [0, 0])
    })
  )

  test.effect("are told who took a run to the end, though the run is given up meanwhile", () =>
    Effect.gen(function* () {
      const [isTold, goesOn, isDone] = yield* Effect.all([Latch.make(), Latch.make(), Ref.make(false)])
      const onRouteSettled = () => Effect.andThen(isTold.open, Effect.andThen(goesOn.await, Ref.set(isDone, true)))
      const { opened } = yield* listening({ hooks: { onRouteSettled } })
      const waiting = yield* Effect.forkChild(calls.Run(opened))
      yield* isTold.await
      const givingUp = yield* Effect.forkChild(Fiber.interrupt(waiting), { startImmediately: true })
      yield* goesOn.open
      yield* Fiber.join(givingUp)
      assert.isTrue(yield* Effect.repeat(Ref.get(isDone), { until: (done) => done }))
    })
  )

  test.effect.each<readonly [does: string, end: Effect.Effect<void>]>([
    ["ends well", Effect.void],
    ["dies", Effect.die("broken")],
    ["interrupts itself", Effect.interrupt]
  ])("are all told, in the order they were attached, when the first %s", ([, end]) =>
    Effect.gen(function* () {
      const heard = yield* Ref.make<ReadonlyArray<string>>([])
      const hear = (name: string) => Ref.update(heard, (all) => Array.append(all, name))
      const { context, pool } = yield* openPool([{}])
      const attach = (hooks: PoolHooks.PoolHooks) =>
        Layer.build(PoolHooks.layer(hooks).pipe(Layer.provide(Layer.succeedContext(context))))
      yield* attach({ onRouteSettled: () => Effect.andThen(hear("first"), end) })
      yield* attach({ onRouteSettled: () => hear("second") })
      yield* pool("GetObjectInfo", {})
      assert.deepStrictEqual(yield* Ref.get(heard), ["first", "second"])
    })
  )

  // As two servers have, and a program with two pools.
  test.effect("of one layer hear once of each pool it is over, in however many builds", () =>
    Effect.gen(function* () {
      const heard = yield* Ref.make(0)
      const Counting = PoolHooks.layer({ onRouteDecision: () => Ref.update(heard, (times) => times + 1) })
      const [first, second] = yield* Effect.all([openPool([{}]), openPool([{}])])
      const over = ({ context }: typeof first) => Counting.pipe(Layer.provide(Layer.succeedContext(context)))
      yield* Layer.build(Layer.merge(over(first), over(second)))
      yield* Effect.scoped(Effect.andThen(Layer.build(over(first)), first.pool("GetObjectInfo", {})))
      assert.strictEqual(yield* Ref.get(heard), 1)
      yield* second.pool("GetObjectInfo", {})
      assert.strictEqual(yield* Ref.get(heard), 2)
      // What closed was not the last to have them.
      yield* first.pool("GetObjectInfo", {})
      assert.strictEqual(yield* Ref.get(heard), 3)
    })
  )

  test.effect("have what the effect that makes them opens until their layer closes", () =>
    Effect.gen(function* () {
      const heard = yield* Ref.make<ReadonlyArray<string>>([])
      const hear = (line: string) => Ref.update(heard, (all) => Array.append(all, line))
      const { context, pool } = yield* openPool([{}])
      const Made = PoolHooks.layerEffect(
        Effect.as(
          Effect.acquireRelease(hear("opened"), () => hear("closed")),
          { onRouteDecision: () => hear("told") }
        )
      ).pipe(Layer.provide(Layer.succeedContext(context)))
      yield* Effect.scoped(Effect.andThen(Layer.build(Made), pool("GetObjectInfo", {})))
      yield* pool("GetObjectInfo", {})
      assert.deepStrictEqual(yield* Ref.get(heard), ["opened", "told", "closed"])
    })
  )

  // `HttpRouter.serve` builds what it serves apart, as `Served` does here.
  test.effect("leave what a program shares above and below them shared", () =>
    Effect.gen(function* () {
      const built = yield* Ref.make(0)
      const { backends } = yield* openPool([{}])
      const Shared = Layer.effectDiscard(Ref.update(built, (times) => times + 1))
      const Pool = Layer.provideMerge(PoolHooks.layer({}), Layer.succeed(ComfyBackends.ComfyBackends, backends))
      const Served = Layer.effectDiscard(Layer.build(Shared))
      yield* Layer.build(Served.pipe(Layer.provide(Layer.merge(Pool, Shared))))
      assert.strictEqual(yield* Ref.get(built), 1)
    })
  )

  test.effect("of one host or client hear of its calls alone, once each, as the pool's own do of all", () =>
    Effect.gen(function* () {
      const heard = yield* Ref.make<ReadonlyArray<string>>([])
      const hooksOf = (name: string): PoolHooks.CallHooks => {
        const hear = (line: string) => Ref.update(heard, (all) => Array.append(all, `${name}: ${line}`))
        return {
          onRouteDecision: ({ backendId }) => hear(`to ${backendId}`),
          onFailover: ({ to }) => hear(`on to ${to}`),
          onRouteSettled: ({ backendId }) => hear(`by ${backendId}`)
        }
      }
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1], storage: "shared", hooks: hooksOf("pool") })
      yield* opened.reach(gpu0, mute)
      const { context, router } = opened
      const listened = yield* openPoolHost(opened, { hooks: hooksOf("host") })
      const other = yield* openPoolHost(opened)
      const client = yield* Layer.build(
        ComfyPool.layerClient({ router, hooks: hooksOf("client") }).pipe(Layer.provide(Layer.succeedContext(context)))
      )
      const heardOf = (pool: Pool["pool"]) =>
        Effect.andThen(Effect.andThen(Ref.set(heard, []), pool("GetObjectInfo", {})), Ref.get(heard))
      const lines = ["to gpu-0", "on to gpu-1", "by gpu-1"]
      const toldTo = (...names: ReadonlyArray<string>) =>
        Array.flatMap(lines, (line) => Array.map(names, (name) => `${name}: ${line}`))
      assert.deepStrictEqual(yield* heardOf(yield* listened.poolClient()), toldTo("pool", "host"))
      assert.deepStrictEqual(yield* heardOf(yield* other.poolClient()), toldTo("pool"))
      assert.deepStrictEqual(yield* heardOf(Context.get(client, ComfyPool.PoolClient)), toldTo("pool", "client"))
      yield* Ref.set(heard, [])
      yield* (yield* listened.poolClient(undefined, rpcOf(gpu1)))("GetSystemStats")
      assert.deepStrictEqual(yield* Ref.get(heard), [
        "pool: to gpu-1",
        "host: to gpu-1",
        "pool: by gpu-1",
        "host: by gpu-1"
      ])
    })
  )

  test("of one host cannot ask for the health of a backend, which only the pool's are told", () => {
    type Options = Pick<MultiHost.Options, "hooks"> | Pick<ComfyPool.Options, "hooks">
    expectTypeOf<{ readonly hooks: PoolHooks.PoolHooks }>().not.toExtend<Options>()
    expectTypeOf<{ readonly hooks: PoolHooks.CallHooks }>().toExtend<Options>()
  })

  test.effect("hear of a call to its end when they are detached meanwhile, and of none after it", () =>
    Effect.gen(function* () {
      const [isTold, goesOn, settled] = yield* Effect.all([Latch.make(), Latch.make(), Ref.make(0)])
      const { context, pool } = yield* openPool([{}])
      const Slow = PoolHooks.layer({
        onRouteDecision: () => Effect.andThen(isTold.open, goesOn.await),
        onRouteSettled: () => Ref.update(settled, (times) => times + 1)
      })
      const asking = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(Slow.pipe(Layer.provide(Layer.succeedContext(context))))
          const fiber = yield* Effect.forkDetach(pool("GetObjectInfo", {}))
          yield* isTold.await
          return fiber
        })
      )
      yield* goesOn.open
      yield* Fiber.join(asking)
      yield* pool("GetObjectInfo", {})
      assert.strictEqual(yield* Ref.get(settled), 1)
    })
  )

  test.effect.each(Record.keys(prompts))("keep a %s from being sent when one interrupts it at the decision", (call) =>
    Effect.gen(function* () {
      const { opened } = yield* listening({ hooks: { onRouteDecision: () => Effect.interrupt } })
      const exit = yield* Effect.exit(calls[call](opened))
      assert.isTrue(Exit.hasInterrupts(exit))
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 0])
    })
  )

  // ComfyUI has the prompt when `onRouteSettled` is called: a caller who is
  // told that the call failed would send it again.
  test.effect.each<readonly [says: string, hooks: PoolHooks.PoolHooks, call: keyof typeof prompts]>(
    Array.flatMap(Record.keys(prompts), (call) => [
      ["is told of the decision and dies", { onRouteDecision: () => Effect.die("broken") }, call] as const,
      ["is told who took it and dies", { onRouteSettled: () => Effect.die("broken") }, call] as const,
      ["is told who took it and interrupts itself", { onRouteSettled: () => Effect.interrupt }, call] as const
    ])
  )("change nothing about a prompt when one %s", ([says, hooks, call]) =>
    Effect.gen(function* () {
      const { opened } = yield* listening({ hooks })
      const { keep, lines } = keepingLog()
      yield* keep(calls[call](opened))
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
      const isLogged = Array.some(lines, (line) => String.includes(line, "PoolHooks callback failed"))
      assert.strictEqual(isLogged, String.endsWith(says, "dies"))
    })
  )
})
