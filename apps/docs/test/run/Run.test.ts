import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import { Heard, RunBroke } from "../../src/run/Heard.ts"
import { endOf, type Moment, type Recording, start } from "../../src/run/Recording.ts"
import { begin, broken, brokeAt, heard, isAtEnd, movedTo, paused, resumed, type Run } from "../../src/run/Run.ts"

const { Executing, Progress, Succeeded } = Heard.cases

/** It loads for a second, samples for four, and saves for one. */
const recording: Recording = {
  spans: [
    { node: "load", from: 0, to: 1, steps: 0 },
    { node: "sample", from: 1, to: 5, steps: 4 },
    { node: "save", from: 5, to: 6, steps: 0 }
  ],
  seconds: 6,
  kept: []
}
const run = begin(1, recording, false)
const middle: Moment = { over: 1, step: 2 }
const all = (first: Run, events: ReadonlyArray<Heard>): Run =>
  Array.reduce(events, first, (each, event) => heard(each, event))
const load = Executing.make({ nodeId: "load" })
const step = (value: number) => Progress.make({ nodeId: "sample", value, max: 4 })

describe("a run that goes on from its middle", () => {
  it("doesn't go back for what it tells of the start", () => {
    const later = movedTo(run, middle)
    assert.deepStrictEqual(all(later, [load]).moment, middle)
    assert.deepStrictEqual(all(later, [load, step(1)]).moment, middle)
    const next = all(later, [load, step(1), step(3)])
    assert.deepStrictEqual(next.moment, { over: 1, step: 3 })
    assert.strictEqual(next.node, "sample")
    assert.deepStrictEqual(next.recording, recording)
  })

  it("is through like any other", () => {
    const over = all(movedTo(run, middle), [load, step(4), Executing.make({ nodeId: "save" }), Succeeded.make({})])
    assert.isTrue(isAtEnd(over))
    assert.isTrue(over.isMade)
    assert.strictEqual(over.mode, "still")
  })
})

describe("a run that stands still", () => {
  it("has to run on, or only plays on once all of it is there", () => {
    const unmade = paused(movedTo(run, middle))
    assert.deepInclude(resumed(unmade), { mode: "live", moment: middle })
    assert.deepInclude(resumed({ ...unmade, isMade: true }), { mode: "replay", moment: middle })
  })

  it("plays from the start again once it is at its end", () => {
    const over = heard(run, Succeeded.make({}))
    assert.deepInclude(resumed(over), { mode: "replay", moment: start })
  })
})

describe("a run that broke", () => {
  const error = new RunBroke({ nodeId: "sample", type: "OutOfMemoryError", message: "Allocation on device" })

  it("is at the node that raised, also when its clock was past that", () => {
    const late = broken(movedTo(run, { over: 2, step: 0 }), error)
    assert.deepStrictEqual(late.moment, { over: 1, step: 0 })
    assert.strictEqual(late.mode, "still")
    assert.strictEqual(brokeAt(late)?.message, "Allocation on device")
  })

  it("says so only while its clock is there", () => {
    const late = broken(all(run, [load, step(1)]), error)
    assert.isNull(brokeAt(movedTo(late, start)))
    assert.isNull(brokeAt(movedTo(late, endOf(recording))))
    assert.isNotNull(brokeAt(movedTo(late, middle)))
  })

  it("says so everywhere when it never came to a node", () => {
    const refused = broken(run, new RunBroke({ type: "ComfyUnreachable", message: "It doesn’t answer." }))
    assert.isNotNull(brokeAt(movedTo(refused, middle)))
  })
})
