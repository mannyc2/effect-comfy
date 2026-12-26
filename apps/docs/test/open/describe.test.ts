import { assert, describe, it } from "@effect/vitest"
import { gpuOf } from "../../src/data/Gpus.ts"
import { costLike } from "../../src/open/describe.ts"
import { originOf, timeOf } from "../../src/workbench/Facts.ts"

describe("what someone's own workflow takes", () => {
  it("goes by one like it, and is an estimate also where that one was measured", () => {
    const measured = { computer: 40, smaller: [], cards: {} }
    const like = {
      task: "image",
      settings: { steps: 10 },
      cost: { load: 1, once: 0, step: 1, steps: 10, memory: 8, measured }
    } as const
    const gpu = gpuOf("rtx-4090")
    for (const settings of [{ steps: 10 }, { steps: 20 }]) {
      const cost = costLike(like, settings)
      assert.strictEqual(timeOf(cost, gpu, false), `it should take ${settings.steps} seconds`)
      assert.include(originOf(cost, gpu, false), "we haven’t measured this workflow")
    }
  })
})
