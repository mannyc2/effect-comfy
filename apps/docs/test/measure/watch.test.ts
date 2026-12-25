import { assert, describe, it } from "@effect/vitest"
import { Array, Option } from "effect"
import { nothing, runOf, watched } from "../../src/measure/watch.ts"
import { Heard } from "../../src/run/Heard.ts"
import { cost } from "../estimate/costs.ts"
import { picture } from "../estimate/workflows.ts"

const { Cached, Executing, Progress, Succeeded } = Heard.cases
const workflow = picture("z_image_turbo_bf16.safetensors")

/** Its files, 10 seconds, then 4 steps of which the first takes 3 seconds and the others 0.5. */
const whole: ReadonlyArray<Heard> = [
  Cached.make({ nodes: [] }),
  Executing.make({ nodeId: "1", at: 0 }),
  Executing.make({ nodeId: "6", at: 10 }),
  ...Array.map([13, 13.5, 14, 14.5], (at, index) => Progress.make({ nodeId: "6", value: index + 1, max: 4, at })),
  Executing.make({ nodeId: "7", at: 14.5 }),
  // A decoder that works in tiles tells of those as if they were steps.
  Progress.make({ nodeId: "7", value: 1, max: 2, at: 14.7 }),
  Progress.make({ nodeId: "7", value: 2, max: 2, at: 15 }),
  Succeeded.make({ at: 15 })
]

const timed = (events: ReadonlyArray<Heard>) =>
  runOf({ workflow: "fox", cost }, workflow, Array.reduce(events, nothing, watched))

describe("what a run took", () => {
  it("is the time of a step without the first, and of all of it", () => {
    assert.deepStrictEqual(timed(whole), Option.some({ workflow: "fox", cost, seconds: 15, step: 0.5, isFirst: true }))
  })

  it("has no reading in it once the files are kept", () => {
    const [, , ...rest] = whole
    const run = timed([Cached.make({ nodes: ["1", "2", "3", "4"] }), ...rest])
    assert.isFalse(Option.getOrThrow(run).isFirst)
  })

  it("is nothing for one that sampled nothing, or that didn't end", () => {
    const kept = [Cached.make({ nodes: ["1", "2", "3", "4", "5", "6"] }), Executing.make({ nodeId: "7", at: 0 })]
    assert.isTrue(Option.isNone(timed([...kept, Succeeded.make({ at: 0.4 })])))
    assert.isTrue(Option.isNone(timed(Array.dropRight(whole, 1))))
  })

  it("is nothing for one that nobody timed", () => {
    assert.isTrue(Option.isNone(timed([Executing.make({ nodeId: "6" }), Succeeded.make({})])))
  })
})
