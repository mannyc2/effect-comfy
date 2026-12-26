import { assert, describe, it } from "@effect/vitest"
import { left, moved, nowhere, pressed, shifted, type Told } from "../../src/viewer/pointing.ts"

const seed = { node: "3", input: "seed" }
const prompt = { node: "6" }
const at = { x: 100, y: 100 }
const told = ([, tell]: Told) => tell?.focus
/** Someone points at the seed. */
const [onSeed] = moved(nowhere, at, seed)

describe("what someone points at in the code", () => {
  it("is told once, for as long as the pointer is on it", () => {
    assert.deepStrictEqual(told(moved(nowhere, at, seed)), seed)
    assert.isUndefined(told(moved(onSeed, { x: 101, y: 100 }, { ...seed })))
    assert.deepStrictEqual(told(moved(onSeed, { x: 101, y: 130 }, prompt)), prompt)
    assert.isNull(told(moved(onSeed, { x: 101, y: 130 }, null)))
    assert.isNull(told(left(onSeed)))
    assert.isUndefined(told(left(nowhere)))
  })

  it("isn't what comes under a pointer that rests while the code moves", () => {
    const shift = shifted(onSeed, prompt)
    assert.isNull(told(shift))
    const [resting] = shift
    assert.isUndefined(told(shifted(resting, seed)))
    // A hand trembles, and that is no pointing either.
    const trembled = moved(resting, { x: 104, y: 103 }, prompt)
    assert.isUndefined(told(trembled))
    assert.deepStrictEqual(told(moved(trembled[0], { x: 110, y: 100 }, prompt)), prompt)
  })

  it("stays the same while the code moves with it under the pointer", () => {
    assert.isUndefined(told(shifted(onSeed, { ...seed })))
  })

  it("isn't what a press leads away from, until the pointer moves", () => {
    const after = pressed(at)
    assert.isUndefined(told(shifted(after, prompt)))
    assert.isUndefined(told(moved(after, { x: 103, y: 100 }, seed)))
    // The page has forgotten what it was told before, so it hears of the same once more.
    assert.deepStrictEqual(told(moved(after, { x: 120, y: 100 }, seed)), seed)
    assert.isNull(told(left(after)))
  })
})
