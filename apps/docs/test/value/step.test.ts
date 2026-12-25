import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import type { Value } from "../../src/data/Doc.ts"
import { stepped } from "../../src/value/step.ts"

const by = (value: Value, steps: number, step: number, ends: { readonly min?: number; readonly max?: number } = {}) =>
  Option.getOrNull(stepped(value, steps, { key: "it", type: "FLOAT", step, ...ends }))

describe("a step of a number", () => {
  it("has as many digits as its step and itself, and no more", () => {
    assert.strictEqual(by(0.7, 1, 0.1), 0.8)
    assert.strictEqual(by(0.2, 1, 0.1), 0.3)
    assert.strictEqual(by(0.125, 1, 0.1), 0.225)
    assert.strictEqual(by(20, -1, 1), 19)
  })

  it("is not lost when it is so small that it is written with a power", () => {
    assert.strictEqual(by(0, 1, 1e-9), 1e-9)
    assert.strictEqual(by(3e-9, -1, 1e-9), 2e-9)
    assert.strictEqual(by(0, 1, 2.5e-7), 2.5e-7)
    assert.strictEqual(by(0.0001, 1, 0.0000001), 0.0001001)
  })

  it("ends where its class does, and is nothing for what is no number", () => {
    assert.strictEqual(by(9, 5, 1, { max: 10 }), 10)
    assert.strictEqual(by(1, -5, 1, { min: 0 }), 0)
    assert.strictEqual(by("euler", 1, 1), null)
  })
})
