/**
 * What `PoolHooks` are told of the calls a pool sends: the backend each is to
 * go to, a move to the next one, and, once, the backend that took it.
 * `host/Operations.test.ts` has the metrics made of it.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Deferred, Effect, Exit, Fiber, Latch, Layer, Option, Record, Ref, Stream, String } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyRouter, type PoolHooks, PoolRouting, type PoolSchema } from "../../src/pool/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { answers, cutShort, type Network, only, passesAfter, proxyError, refused, signInPage, up } from "../network.ts"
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
        router: Layer.succeed(
          ComfyRouter.ComfyRouter,
          ComfyRouter.ComfyRouter.of({ route: () => Effect.succeed([first, gpu1]) })
        ),
        breaker: { tripPolicy: CircuitBreaker.consecutive(1) }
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
      const all = yield* Effect.repeat(told, { until: (lines) => lines.length > 1 })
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
  test.effect.each<readonly [says: string, hooks: PoolHooks.PoolHooks["Service"], call: keyof typeof prompts]>(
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
