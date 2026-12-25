// @name paint.test.ts
// oxlint-disable effecttsgo/strict-effect-provide -- each test has a ComfyUI of its own
import { assert, it } from "@effect/vitest"
import { Cause, Duration, Effect } from "effect"
import { ComfyError } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { TestClock } from "effect/testing"
import { paint } from "./paint.ts"
import { picture } from "./workflow.ts"

const balloons = {
  text: "hot air balloons over a meadow",
  width: 1024,
  height: 1024
}
const { ids, workflow } = picture(balloons)
const { Default, Fail, Succeed } = FakeComfy.Outcome.cases

it.effect("paints what it is asked for", () =>
  Effect.gen(function* () {
    const { submittedWorkflows } = yield* FakeComfy.Fake
    const bytes = yield* paint(balloons)
    assert.deepStrictEqual(bytes, FakeComfy.imageBytes)
    assert.deepStrictEqual(yield* submittedWorkflows, [workflow])
  }).pipe(Effect.provide(FakeComfy.layerClient))
)

const DiskFull = FakeComfy.layerClientWith({
  onPrompt: () =>
    Effect.succeed(
      Fail.make({
        nodeId: ids.picture,
        exceptionType: "OSError",
        message: "[Errno 28] No space left on device"
      })
    )
})

it.effect("tries only once when the disk is full", () =>
  Effect.gen(function* () {
    const { submittedWorkflows } = yield* FakeComfy.Fake
    const error = yield* Effect.flip(paint(balloons))
    assert.instanceOf(error, ComfyError.RunFailed)
    assert.lengthOf(yield* submittedWorkflows, 1)
  }).pipe(Effect.provide(DiskFull))
)

const FullAtFirst = FakeComfy.layerClientWith({
  onPrompt: Effect.fnUntraced(function* () {
    const { submittedWorkflows } = yield* FakeComfy.Fake
    const before = yield* submittedWorkflows
    return before.length > 0
      ? Default.make({})
      : Fail.make({
          nodeId: ids.sampler,
          exceptionType: "torch.OutOfMemoryError",
          message:
            "Allocation on device 0 would exceed allowed memory."
        })
  })
})

const skipTime = Effect.forever(TestClock.adjust("1 second"))

it.effect("tries again a minute after the GPU was full", () =>
  Effect.gen(function* () {
    const { submittedWorkflows } = yield* FakeComfy.Fake
    const bytes = yield* Effect.raceFirst(paint(balloons), skipTime)
    assert.deepStrictEqual(bytes, FakeComfy.imageBytes)
    assert.lengthOf(yield* submittedWorkflows, 2)
  }).pipe(Effect.provide(FullAtFirst))
)

const Stuck = FakeComfy.layerClientWith({
  onPrompt: () =>
    Effect.succeed(
      Succeed.make({ takes: { [ids.sampler]: Duration.hours(1) } })
    )
})

it.effect("gives up after ten minutes, and stops the run", () =>
  Effect.gen(function* () {
    const { posted } = yield* FakeComfy.Fake
    const run = Effect.raceFirst(paint(balloons), skipTime)
    const error = yield* Effect.flip(run)
    assert.instanceOf(error, Cause.TimeoutError)
    const stops = yield* posted("/interrupt").pipe(
      Effect.repeat({ until: (all) => all.length > 0 })
    )
    assert.lengthOf(stops, 1)
  }).pipe(Effect.provide(Stuck))
)
