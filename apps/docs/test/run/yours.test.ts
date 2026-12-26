import { assert, describe, it, vi } from "@effect/vitest"
import { Array, Context, Deferred, Duration, Effect, Fiber, Layer, LayerMap, Option, Ref, Schema, Stream } from "effect"
import { ComfyClient, ComfyError } from "effect-comfy"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { ApiWorkflow } from "effect-comfy/workflow"
import type { DidNotLoad } from "../../src/app/chunk.ts"
import { Comfys } from "../../src/comfy/Comfys.ts"
import { Heard, type Plan } from "../../src/run/Heard.ts"
import { start } from "../../src/run/yours.ts"

const { Fake } = FakeComfy
const at = "http://127.0.0.1:8188"
const planned = Effect.map(Schema.decodeUnknownEffect(ApiWorkflow.Nodes)(Samples.txt2img), (workflow): Plan => ({
  workflow,
  at,
  recording: { spans: [], seconds: 0, kept: [] },
  from: { over: 0, step: 0 },
  rate: 1,
  result: null,
  picture: null,
  paint: null,
  fails: null
}))
const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
const refused = new ComfyError.ComfyRequestError({
  reason: new ComfyError.ErrorStatus({ status: 400, message: "Bad Request" })
})

/** Pictures that load at once. Outside a browser there are none. */
const pictures = Effect.acquireRelease(
  Effect.sync(() =>
    vi.stubGlobal(
      "Image",
      class {
        src = ""
        decode = () => Promise.resolve()
      }
    )
  ),
  () => Effect.sync(() => vi.unstubAllGlobals())
)

/** What runs a plan on a fake ComfyUI, with other answers to some calls. */
const runs = Effect.fnUntraced(function* (
  answers: (comfy: ComfyClient.ComfyClient["Service"]) => ComfyClient.Replacements,
  options: FakeComfy.Options = {}
) {
  yield* pictures
  const context = yield* Layer.build(
    ComfyClient.layerReplacing((comfy) => answers(comfy)).pipe(Layer.provideMerge(FakeComfy.layerClientWith(options)))
  )
  const comfys = Layer.effect(
    Comfys,
    LayerMap.make((_address: string): Layer.Layer<ComfyClient.ComfyClient, DidNotLoad> =>
      Layer.succeed(ComfyClient.ComfyClient, Context.get(context, ComfyClient.ComfyClient))
    )
  )
  const plan = yield* planned
  const run = yield* Effect.provide(start, yield* Layer.build(comfys))
  return { run: () => run(plan, at), fake: Context.get(context, Fake) }
})

/** ComfyUI takes the first run, and is not heard of again until the second. */
const losingFirst = Effect.map(Ref.make(true), (isFirst) => (comfy: ComfyClient.ComfyClient["Service"]) => ({
  Run: (payload: Parameters<NonNullable<ComfyClient.Replacements["Run"]>>[0]) =>
    Stream.unwrap(
      Effect.map(Ref.getAndSet(isFirst, false), (loses) =>
        loses
          ? Stream.fromEffect(
              Effect.andThen(
                Effect.orDie(comfy("QueuePrompt", { workflow: payload.workflow, promptId: payload.promptId })),
                Effect.fail(unreachable)
              )
            )
          : comfy("Run", payload)
      )
    )
}))

const tagsOf = (events: ReadonlyArray<Heard>) => Array.map(events, ({ _tag }) => _tag)

describe("a run on someone's own ComfyUI", () => {
  it.live("is found again after the page lost it, and nothing is queued twice", () =>
    Effect.gen(function* () {
      const { fake, run } = yield* runs(yield* losingFirst)
      const broke = yield* Effect.flip(Stream.runDrain(run()))
      assert.strictEqual(broke.type, "ComfyUnreachable")
      assert.strictEqual(broke.isLost, true)

      const events = yield* Stream.runCollect(run())
      assert.strictEqual((yield* fake.posted("/prompt")).length, 1)
      assert.isTrue(Array.some(events, (event) => Heard.guards.Executed(event) && event.file !== undefined))
      // Nobody timed it.
      assert.deepStrictEqual(Array.last(events), Option.some(Heard.cases.Succeeded.make({})))

      // Once it is over, the next one is a run of its own.
      yield* Stream.runDrain(run())
      assert.strictEqual((yield* fake.posted("/prompt")).length, 2)
    })
  )

  it.live("is stopped after it was found again", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>()
      const { fake, run } = yield* runs(yield* losingFirst, {
        onPrompt: () => Effect.succeed(FakeComfy.Outcome.cases.Succeed.make({ takes: { "3": Duration.seconds(10) } }))
      })
      yield* Effect.flip(Stream.runDrain(run()))
      const second = yield* Effect.forkChild(
        Stream.runForEach(run(), () => Deferred.succeed(started, undefined)),
        { startImmediately: true }
      )
      yield* Deferred.await(started)
      yield* Fiber.interrupt(second)
      const stops = Array.appendAll(yield* fake.posted("/interrupt"), yield* fake.posted("/queue"))
      assert.isAbove(stops.length, 0)
      assert.strictEqual((yield* fake.posted("/prompt")).length, 1)
    })
  )

  it.live("goes on when what it saved can't be fetched", () =>
    Effect.gen(function* () {
      const { fake, run } = yield* runs(() => ({ GetImage: () => Effect.fail(refused) }))
      const events = yield* Stream.runCollect(run())
      assert.include(tagsOf(events), "Executed")
      assert.strictEqual(tagsOf(events).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* fake.posted("/interrupt"), [])
    })
  )
})
