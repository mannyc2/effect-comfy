import { assert, describe, it } from "@effect/vitest"
import { gpuOf } from "../../src/data/Gpus.ts"
import { costOf } from "../../src/estimate/cost.ts"
import { fitOf, guessOn, type Machine } from "../../src/estimate/fit.ts"
import { cost } from "./costs.ts"
import { turbo } from "./workflows.ts"

const card = (memory: number, more: Partial<Machine> = {}): Machine => ({
  memory,
  speed: 1,
  ram: 32,
  isShared: false,
  ...more
})

describe("how a workflow runs on a card", () => {
  it("has nothing outside where the model and a step have room", () => {
    const { handing, how, outside, seconds } = fitOf(cost, card(24))
    assert.deepStrictEqual({ handing, how, outside }, { handing: 0, how: "fits", outside: 0 })
    assert.closeTo(seconds, cost.once + cost.step * cost.steps, 1e-9)
  })

  it("hands what has no room to the card at each step", () => {
    const { handing, outside, seconds } = fitOf(cost, card(8))
    assert.closeTo(outside, 11.5 - (8 - 0.4 - 0.8), 1e-9)
    assert.closeTo(handing, (8 * outside) / 12, 1e-9)
    assert.closeTo(seconds, cost.once + cost.step * cost.steps + handing, 1e-9)
  })

  it("is slow once that adds more than half of the time", () => {
    // A quick card waits for the same bus as a slow one.
    assert.strictEqual(fitOf(cost, card(8, { speed: 0.2 })).how, "fits")
    assert.strictEqual(fitOf(cost, card(8, { speed: 2 })).how, "slow")
  })

  it("can't run only where a step itself has no room", () => {
    assert.strictEqual(fitOf({ ...cost, model: 200, memory: 201, files: 30 }, card(8)).how, "slow")
    assert.strictEqual(fitOf({ ...cost, room: 7.5 }, card(8)).how, "slow")
    assert.strictEqual(fitOf({ ...cost, room: 7.7 }, card(8)).how, "no")
    // Pixels are made in tiles where they have no room at once.
    assert.strictEqual(fitOf({ ...cost, decoding: 40 }, card(24)).how, "fits")
  })

  it("reads from the disk again what the computer's memory can't keep", () => {
    const { isReread, seconds } = fitOf({ ...cost, files: 45 }, card(24))
    assert.isTrue(isReread)
    assert.closeTo(seconds, cost.once + cost.step * cost.steps + 13 / 2.6, 1e-9)
    assert.isFalse(fitOf({ ...cost, files: 45 }, card(24, { ram: 64 })).isReread)
  })

  it("has one memory on a Mac, of which programs get three quarters", () => {
    const mac = card(16, { isShared: true, ram: 16 })
    assert.strictEqual(fitOf({ ...cost, model: 11, memory: 11.8 }, mac).how, "fits")
    assert.strictEqual(fitOf({ ...cost, model: 11.5, memory: 12.3 }, mac).how, "no")
    assert.strictEqual(fitOf(cost, mac).outside, 0)
  })

  it("tells a model from the same one in Int8 only by what waits outside", () => {
    const [whole, int8] = [costOf(turbo.whole), costOf(turbo.int8)]
    for (const machine of [card(24), card(12, { speed: 0.4 }), card(8), gpuOf("m3-max")]) {
      const [one, other] = [fitOf(whole, machine), fitOf(int8, machine)]
      assert.closeTo(one.seconds - one.handing, other.seconds - other.handing, 1e-9)
    }
  })
})

describe("whose number it is", () => {
  const machine = card(24)
  const guess = guessOn(cost, machine)
  const learned = { times: 1.3, runs: 4, families: {}, same: [] }

  it("is a guess with a wide range", () => {
    const { high, low, source } = fitOf(cost, machine)
    assert.strictEqual(source, "guess")
    assert.closeTo(low, guess * 0.6, 1e-9)
    assert.closeTo(high, guess * 2, 1e-9)
    const rough = fitOf({ ...cost, isRough: true }, machine)
    assert.isTrue(rough.low < low && rough.high > high)
  })

  it("goes by the runs of other models, then by those of its family, then by its own", () => {
    const by = (more: Partial<Machine["learned"] & object>) => fitOf(cost, { ...machine, learned: { ...learned, ...more } })
    const others = by({})
    assert.deepStrictEqual([others.source, others.runs], ["machine", 4])
    assert.closeTo(others.seconds, guess * 1.3, 1e-9)

    const family = by({ families: { "Z-Image-Turbo": { times: 1.1, runs: 2 } } })
    assert.deepStrictEqual([family.source, family.runs], ["family", 2])
    assert.closeTo(family.seconds, guess * 1.1, 1e-9)
    assert.isBelow(family.high / family.low, others.high / others.low)

    const own = by({ same: [{ cost, seconds: 8.1, runs: 2 }] })
    assert.deepStrictEqual([own.source, own.low, own.seconds, own.high], ["itself", 8.1, 8.1, 8.1])
  })

  it("isn't its own any more once a value is changed", () => {
    const same = [{ cost, seconds: 8.1, runs: 2 }]
    assert.strictEqual(fitOf({ ...cost, steps: 9 }, { ...machine, learned: { ...learned, same } }).source, "machine")
  })
})
