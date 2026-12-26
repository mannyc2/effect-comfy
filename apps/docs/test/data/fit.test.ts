import { assert, describe, it } from "@effect/vitest"
import type { Cost } from "../../src/data/Collection.ts"
import { gpuIn, likeOf } from "../../src/comfy/Server.ts"
import { fitOf, gpuOf } from "../../src/data/Gpus.ts"

const estimated: Cost = { load: 1, once: 2, step: 1, steps: 8, memory: 20 }
const measured: Cost = {
  ...estimated,
  measured: {
    computer: 30,
    smaller: [
      { memory: 16, times: 1.5 },
      { memory: 12, times: 2 },
      { memory: 8, times: null }
    ],
    cards: { "rtx-3060": 5 }
  }
}
const own = { ...gpuOf("rtx-4090"), name: "mine" }
/** The card of a ComfyUI that someone connected. */
const connected = (card: string, memory: number) =>
  gpuIn({ address: "", version: null, card, memory, like: likeOf(card, memory) })

describe("what a measured workflow takes", () => {
  it("is what it took, on the cards that it ran on", () => {
    const [here, there] = [fitOf(measured, gpuOf("rtx-4090")), fitOf(measured, gpuOf("rtx-3060"))]
    assert.deepStrictEqual([here.seconds, here.isMeasured], [10, true])
    assert.deepStrictEqual([there.seconds, there.isMeasured], [50, true])
  })

  it("is worked out from the speed of another card, and from the run with as much memory", () => {
    const { isMeasured, seconds, squeezed } = fitOf(measured, gpuOf("rtx-4070"))
    assert.deepStrictEqual([seconds, squeezed, isMeasured], [40, true, false])
    // With 14 GB it has no less than the run with 12 had, and a card with room for all of it loses nothing.
    assert.strictEqual(fitOf(measured, { ...own, memory: 14 }).seconds, 20)
    assert.strictEqual(fitOf(measured, { ...own, memory: 22 }).seconds, 10)
  })

  it("is not that of a card by the same name with less memory", () => {
    assert.isFalse(fitOf(measured, { ...gpuOf("rtx-3060"), memory: 8 }).isMeasured)
  })

  it("was measured only on a card of the same name with all of its memory", () => {
    const small: Cost = { ...measured, memory: 9 }
    const isMeasured = (card: string, memory: number) => fitOf(small, connected(card, memory)).isMeasured
    assert.isTrue(isMeasured("RTX 4090", 24))
    assert.isTrue(isMeasured("RTX 3060", 12))
    // Those go by the card that is most like them: an RTX 4090, and an RTX 3060.
    assert.isFalse(isMeasured("RTX 4090 Laptop", 16))
    assert.isFalse(isMeasured("RTX 3060 Laptop", 12))
    assert.isFalse(isMeasured("RTX 4090", 16))
  })

  it("goes by the size that a card is sold with, of which its driver keeps some", () => {
    assert.strictEqual(fitOf(measured, connected("RTX 4090", 15)).seconds, 15)
    assert.isFalse(fitOf({ ...measured, memory: 16 }, connected("RTX 4090", 15)).squeezed)
  })

  it("is nothing where it ran out of memory", () => {
    assert.isFalse(fitOf(measured, gpuOf("rtx-4060")).fits)
    assert.isTrue(fitOf(measured, gpuOf("rtx-4070")).fits)
  })

  it("is more than what someone waited for", () => {
    const cut: Cost = {
      ...measured,
      measured: { computer: 30, smaller: [{ memory: 8, times: 9, isCut: true }], cards: {} }
    }
    assert.isTrue(fitOf(cut, gpuOf("rtx-4060")).isCut)
    assert.isFalse(fitOf(cut, gpuOf("rtx-4090")).isCut)
  })
})

describe("what any other workflow takes", () => {
  it("grows with each step by what has no room on the card", () => {
    assert.strictEqual(fitOf(estimated, own).seconds, 10)
    assert.strictEqual(fitOf(estimated, { ...own, memory: 14 }).seconds, 10.8)
    assert.isTrue(fitOf(estimated, { ...own, memory: 14 }).squeezed)
  })

  it("is nothing on a card that is far too small", () => {
    assert.isTrue(fitOf(estimated, { ...own, memory: 4 }).fits)
    assert.isFalse(fitOf(estimated, { ...own, memory: 2 }).fits)
    assert.isFalse(fitOf(measured, { ...own, memory: 0 }).fits)
  })
})
