import { assert, describe, it } from "@effect/vitest"
import { gpuOf } from "../../src/data/Gpus.ts"
import { sinceOf } from "../../src/workbench/Facts.ts"

const gpu = gpuOf("rtx-4090")
const cost = { load: 1, once: 0, step: 1, steps: 10, memory: 8, preferred: 0.5 }

describe("how long a run took before someone changed something", () => {
  it("is said when it is another time", () => {
    assert.strictEqual(sinceOf({ ...cost, steps: 20 }, cost, gpu), ", up from 10 seconds before your changes")
    assert.strictEqual(sinceOf({ ...cost, steps: 5 }, cost, gpu), ", down from 10 seconds before your changes")
  })

  it("is not said when it is the same, or when there is no room for one of them", () => {
    assert.strictEqual(sinceOf(cost, cost, gpu), "")
    assert.strictEqual(sinceOf({ ...cost, steps: 20, memory: 400 }, cost, gpu), "")
  })
})
