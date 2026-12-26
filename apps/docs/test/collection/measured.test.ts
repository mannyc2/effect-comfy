import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { checked, costOf, type Run, takesOf } from "../../scripts/collection/measured.ts"

const run: Run = {
  seconds: 10,
  load: 5,
  memory: 20,
  computer: 30,
  smaller: { "16": 9 },
  stopped: { "8": 900 },
  tooSmall: [12],
  cards: { "rtx-3060": 40 },
  nodes: { "3": { class: "KSampler", seconds: 8.5, steps: 4, step: 2 }, "4": { class: "VAEDecode", seconds: 1.5 } }
}
const node = (class_type: string) => ({ class_type, inputs: {} })
const workflow = { "3": node("KSampler"), "4": node("VAEDecode"), "5": node("VAELoader") }

describe("the cost of a measured run", () => {
  it("is that of its steps, and the rest", () => {
    const { measured: _, ...cost } = costOf(run)
    assert.deepStrictEqual(cost, { load: 5, once: 2, step: 2, steps: 4, memory: 20 })
  })

  it("says how many times as long it took with less memory, from the most to the least", () => {
    // A run that was a little quicker with less was as quick.
    assert.deepStrictEqual(costOf(run).measured, {
      computer: 30,
      smaller: [
        { memory: 16, times: 1 },
        { memory: 12, times: null },
        { memory: 8, times: 90, isCut: true }
      ],
      cards: { "rtx-3060": 4 }
    })
  })

  it("is what each node took, and nothing for one that nobody saw at work", () => {
    const estimated = [
      { node: "5", seconds: 1, load: 5 },
      { node: "3", seconds: 1, steps: 9 },
      { node: "4", seconds: 1 }
    ]
    assert.deepStrictEqual(takesOf(run, estimated), [
      { node: "5", seconds: 0, load: 5 },
      { node: "3", seconds: 8.5, steps: 4, step: 2 },
      { node: "4", seconds: 1.5 }
    ])
  })
})

describe("a workflow that was measured", () => {
  it.effect("must still be the same one", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* checked("one", run, workflow), run)
      const other = { ...workflow, "4": node("VAEDecodeTiled") }
      const error = yield* Effect.flip(checked("one", { ...run, cards: { "rtx-1": 2 } }, other))
      assert.deepStrictEqual(error.unknown, ["VAEDecode 4", "rtx-1"])
    })
  )
})
