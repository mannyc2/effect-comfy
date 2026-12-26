import { assert, describe, it } from "@effect/vitest"
import { gpuOf } from "../../src/data/Gpus.ts"
import { memoryOf, originOf, sinceOf, timeOf } from "../../src/workbench/Facts.ts"

const gpu = gpuOf("rtx-4090")
const cost = { load: 1, once: 0, step: 1, steps: 10, memory: 8 }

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

describe("what a page says of a workflow that was measured", () => {
  const smaller = [
    { memory: 16, times: 1.5 },
    { memory: 12, times: null }
  ]
  const measured = { ...cost, memory: 23, measured: { computer: 40, smaller, cards: {} } }

  it("tells a time that someone took from one that is worked out", () => {
    assert.strictEqual(timeOf(measured, gpu, false), "it takes 10 seconds")
    assert.strictEqual(originOf(measured, gpu, false), "We measured this time on a rented RTX 4090.")
    assert.strictEqual(timeOf(measured, gpu, true), "it should take 10 seconds")
    assert.include(originOf(measured, gpu, true), "an estimate from that")
    assert.include(originOf(measured, gpuOf("rtx-4080"), false), "an estimate from that")
    assert.include(originOf(measured, gpuOf("rtx-4070"), false), "also with less of its memory")
    assert.include(originOf(cost, gpu, false), "we haven’t measured this workflow")
  })

  it("says that a run was stopped before its end", () => {
    const cut = {
      ...measured,
      measured: { computer: 40, smaller: [{ memory: 8, times: 9, isCut: true as const }], cards: {} }
    }
    assert.match(timeOf(cut, gpuOf("rtx-4060"), false), /^it should take more than /)
  })

  it("says how it does with the memory of the card", () => {
    assert.strictEqual(
      memoryOf(measured, gpu),
      "It uses 23 GB of your 24 GB of memory, and 40 GB of the computer’s own."
    )
    assert.include(memoryOf(measured, gpuOf("rtx-4080")), "ComfyUI takes 40 GB of that")
    assert.strictEqual(memoryOf(measured, gpuOf("rtx-4070")), "It ran with 16 GB of memory, and 12 GB is too little.")
    assert.include(memoryOf(measured, gpuOf("rtx-5090")), "can use more of your 32")
  })
})
