import { assert, layer } from "@effect/vitest"
import { Effect, MutableRef, Predicate, Schema, Stream } from "effect"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { PoolError, PoolRouting } from "../../src/pool/index.ts"
import { down, lost, passes, refused } from "../network.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

const workflow = {
  "1": { class_type: "KSampler", inputs: {} },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } }
}

const waiting = { "1": { class_type: "Waits", inputs: {} } }

const promptId = ComfySchema.PromptId.make("6a1f0f5e-8c4e-4d0a-9d3c-0e7a5b1c2d3e")

const isRequestError = Schema.is(ComfyError.ComfyRequestError)

/** What a call says of a prompt: that there is one, or not, or that a ComfyUI did not answer. */
const saysOf = <A, E>(call: Effect.Effect<A, E>, isFound: (answer: A) => boolean = () => true) =>
  Effect.match(call, {
    onSuccess: (answer) => (isFound(answer) ? "yes" : "no"),
    onFailure: (error) =>
      isRequestError(error) && Predicate.isTagged(error.reason, "ComfyUnreachable")
        ? "unreachable"
        : Predicate.isTagged(error, "PromptNotFound")
          ? "no"
          : "another failure"
  })

const promptIds = [promptId]

const calls = {
  GetHistory: ({ pool }: Pool) => saysOf(pool("GetHistory", { promptId }), (entries) => entries.length === 1),
  GetJob: ({ pool }: Pool) => saysOf(pool("GetJob", { promptId })),
  WatchPrompt: ({ pool }: Pool) => saysOf(Stream.runDrain(pool("WatchPrompt", { promptId }))),
  GetClusterHistory: ({ control }: Pool) =>
    saysOf(control("GetClusterHistory", { promptId }), (entries) => entries.length === 1),
  LocatePrompt: ({ control }: Pool) => saysOf(control("LocatePrompt", { promptId })),
  Interrupt: ({ pool }: Pool) => saysOf(pool("Interrupt", { promptId })),
  CancelQueued: ({ pool }: Pool) => saysOf(pool("CancelQueued", { promptIds })),
  DeleteHistory: ({ pool }: Pool) => saysOf(pool("DeleteHistory", { promptIds }))
}

/** Has a ComfyUI make a picture that the pool knows nothing of. */
const makeOn = ({ on }: Pool, id: typeof gpu0) => on(id, ({ Run }) => Stream.runDrain(Run({ workflow, promptId })))

/** What a call says once `gpu-1` has made the prompt, or not, and a backend is down. */
const ask = Effect.fnUntraced(function* (call: keyof typeof calls, isMade: boolean, isDown?: typeof gpu0) {
  const opened = yield* openPool([{}, {}])
  yield* isMade ? makeOn(opened, gpu1) : Effect.void
  yield* isDown === undefined ? Effect.void : opened.reach(isDown, down)
  return yield* calls[call](opened)
}, Effect.scoped)

layer(Platform)("A pool asked for a prompt it has no record of", (test) => {
  test.effect.each<
    readonly [call: keyof typeof calls, ofOneThatIsThere: string, whenAnotherIsDown: string, ofNone: string]
  >([
    ["GetHistory", "yes", "yes", "no"],
    ["GetJob", "yes", "yes", "no"],
    ["WatchPrompt", "yes", "yes", "no"],
    ["GetClusterHistory", "yes", "yes", "no"],
    ["LocatePrompt", "yes", "yes", "no"],
    ["Interrupt", "yes", "yes", "yes"],
    // Each is asked to cancel it, and the one that is down may have it too.
    ["CancelQueued", "yes", "unreachable", "yes"],
    ["DeleteHistory", "yes", "unreachable", "yes"]
  ])("%s says there is none only when every backend says so", ([name, ofOne, whenAnotherIsDown, ofNone]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* Effect.all({
          one: ask(name, true),
          anotherIsDown: ask(name, true, gpu0),
          itsOwnIsDown: ask(name, true, gpu1),
          none: ask(name, false),
          noneAndOneIsDown: ask(name, false, gpu1)
        }),
        {
          one: ofOne,
          anotherIsDown: whenAnotherIsDown,
          itsOwnIsDown: "unreachable",
          none: ofNone,
          noneAndOneIsDown: "unreachable"
        }
      )
    })
  )

  test.effect.each(["GetHistory", "GetJob", "GetClusterHistory", "LocatePrompt", "CancelQueued"] as const)(
    "%s does not say that a prompt is not there when only the answer to it was lost",
    (name) =>
      Effect.gen(function* () {
        const opened = yield* openPool([{}, {}])
        const isSent = MutableRef.make(false)
        yield* opened.reach(gpu1, {
          ...down,
          http: ({ path }) => {
            if (path === "/api/prompt") {
              MutableRef.set(isSent, true)
              return lost
            }
            return MutableRef.get(isSent) ? refused : passes
          }
        })
        const queue = opened.pool("QueuePrompt", { workflow: waiting, promptId })
        yield* Effect.flip(PoolRouting.withBackend(queue, gpu1))
        assert.lengthOf(yield* opened.fakes[1]!.posted("/prompt"), 1)
        assert.strictEqual(yield* calls[name](opened), "unreachable")
      })
  )

  test.effect.each(["GetHistory", "GetJob", "WatchPrompt"] as const)(
    "%s asks no other than the one it is told to",
    (name) =>
      Effect.gen(function* () {
        const opened = yield* openPool([{}, {}])
        yield* makeOn(opened, gpu1)
        assert.strictEqual(yield* PoolRouting.withBackend(calls[name](opened), gpu0), "no")
        assert.strictEqual(yield* PoolRouting.withBackend(calls[name](opened), gpu1), "yes")
      })
  )

  test.effect("fails when it has no backend to ask", () =>
    Effect.gen(function* () {
      const { dynamic, pool } = yield* openPool([{}])
      yield* dynamic.deregister(gpu0)
      const error = yield* Effect.flip(pool("GetHistory", { promptId }))
      assert.instanceOf(error, PoolError.NoAvailableBackend)
      assert.deepStrictEqual(error.reason, PoolError.NoBackendReason.cases.EmptyPool.make({}))
    })
  )
})

layer(Platform)("A pool asked for a prompt it sent to a backend", (test) => {
  test.effect("asks that one alone, and believes it when it has the prompt no more", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* Stream.runDrain(PoolRouting.withBackend(opened.pool("Run", { workflow, promptId }), gpu1))
      yield* opened.reach(gpu0, down)
      assert.strictEqual(yield* calls.GetHistory(opened), "yes")
      assert.strictEqual(yield* calls.DeleteHistory(opened), "yes")
      assert.strictEqual(yield* calls.GetHistory(opened), "no")
      assert.strictEqual(yield* calls.GetJob(opened), "no")
    })
  )

  test.effect("still finds it there after another refused a prompt of the same id", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* Stream.runDrain(PoolRouting.withBackend(opened.pool("Run", { workflow, promptId }), gpu0))
      const bad = { "1": { class_type: "BadNode", inputs: {} } }
      const again = opened.pool("QueuePrompt", { workflow: bad, promptId })
      assert.instanceOf(yield* Effect.flip(PoolRouting.withBackend(again, gpu1)), ComfyError.PromptValidationError)
      assert.strictEqual(yield* calls.GetHistory(opened), "yes")
    })
  )

  test.effect("cancels on each backend what is there, and what may be", () =>
    Effect.gen(function* () {
      const { fakes, pool } = yield* openPool([{}, {}])
      const queue = pool("QueuePrompt", { workflow: waiting })
      const { promptId: onGpu0 } = yield* PoolRouting.withBackend(queue, gpu0)
      const { promptId: onGpu1 } = yield* PoolRouting.withBackend(queue, gpu1)
      yield* pool("CancelQueued", { promptIds: [onGpu0, onGpu1, promptId, onGpu0] })
      assert.deepStrictEqual(yield* Effect.forEach(fakes, (fake) => fake.posted("/queue")), [
        [{ delete: [onGpu0, promptId] }],
        [{ delete: [onGpu1, promptId] }]
      ])
      yield* pool("CancelQueued", { promptIds: [] })
      assert.strictEqual((yield* pool("GetQueue")).pending.length, 0)
    })
  )

  test.effect("interrupts it there, and whatever runs only on a backend the caller names", () =>
    Effect.gen(function* () {
      const { fakes, pool } = yield* openPool([{}, {}])
      const interrupts = Effect.forEach(fakes, (fake) => fake.posted("/interrupt"))
      yield* PoolRouting.withBackend(pool("QueuePrompt", { workflow: waiting, promptId }), gpu1)
      yield* pool("Interrupt", { promptId })
      assert.deepStrictEqual(yield* interrupts, [[], [{ prompt_id: promptId }]])
      const any = pool("Interrupt", { any: true })
      assert.instanceOf(yield* Effect.flip(any), PoolError.BackendRequired)
      yield* PoolRouting.withBackend(any, gpu0)
      assert.deepStrictEqual(yield* interrupts, [[{}], [{ prompt_id: promptId }]])
    })
  )
})
