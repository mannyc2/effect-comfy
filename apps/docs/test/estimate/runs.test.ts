import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import { gpuOf } from "../../src/data/Gpus.ts"
import { fitOf, guessOn, stepOn } from "../../src/estimate/fit.ts"
import { learnedFrom, type Run } from "../../src/estimate/runs.ts"
import { cost } from "./costs.ts"

const machine = gpuOf("rtx-4070")
const step = stepOn(cost, machine)
const other = { ...cost, family: "FLUX.1", step: 1, model: 11 }

const run = (more: Partial<Run> = {}): Run => ({ workflow: "fox", cost, seconds: 10, step, isFirst: false, ...more })
const learned = (...runs: ReadonlyArray<Run>) => Option.getOrThrow(learnedFrom(runs, machine))

describe("what the runs on a machine say", () => {
  it("is nothing without any, or with one that only read files", () => {
    const { step: _, ...without } = run({ isFirst: true })
    assert.isTrue(Option.isNone(learnedFrom([], machine)))
    assert.isTrue(Option.isNone(learnedFrom([without], machine)))
  })

  it("is how much slower the steps are than guessed, in the middle of all runs", () => {
    const { runs, times } = learned(run({ step: step * 1.3 }), run({ step: step * 1.2 }), run({ step: step * 9 }))
    assert.closeTo(times, 1.3, 1e-9)
    assert.strictEqual(runs, 3)
  })

  it("goes by the whole run where a model takes no steps", () => {
    const { step: _, ...without } = run({ seconds: guessOn(cost, machine) * 1.5 })
    assert.closeTo(learned(without).times, 1.5, 1e-9)
  })

  it("is kept apart for each family", () => {
    const { families, times } = learned(
      run({ step: step * 1.1 }),
      run({ cost: other, step: stepOn(other, machine) * 1.5 })
    )
    assert.closeTo(families["Z-Image-Turbo"]?.times ?? 0, 1.1, 1e-9)
    assert.closeTo(families["FLUX.1"]?.times ?? 0, 1.5, 1e-9)
    assert.closeTo(times, 1.3, 1e-9)
  })

  it("is the time itself for the same workflow, once its files were in memory", () => {
    const first = run({ isFirst: true, seconds: 18.1 })
    assert.strictEqual(fitOf(cost, { ...machine, learned: learned(first) }).source, "family")
    const fit = fitOf(cost, { ...machine, learned: learned(first, run({ seconds: 8.1 })) })
    assert.deepStrictEqual([fit.source, fit.seconds, fit.runs], ["itself", 8.1, 1])
    // And the ten seconds more were for its files.
    assert.closeTo(fit.load, 10, 1e-9)
  })
})
