import { assert, describe, it } from "@effect/vitest"
import { Array } from "effect"
import { asksForColor, saysNothing, wayOf, wishesIn } from "../../src/page/ways.ts"

describe("asksForColor", () => {
  it.each(["cream", "a darker green", "Make the laces cream", "Turn the bag navy", "make it a little warmer"])(
    "takes %j for a colour",
    (words) => assert.isTrue(asksForColor(words))
  )

  it.each([
    "",
    "cream laces",
    "Make the laces cream leather",
    "green velvet",
    "Remove the sticker",
    "Replace it with a red one"
  ])("takes %j for a thing", (words) => assert.isFalse(asksForColor(words)))
})

describe("wayOf", () => {
  it.each([
    ["Make it navy", "color"],
    ["Make the buckle brass with a round pin", "new"],
    ["Put it on white marble", "around"],
    ["Stand the bottles in the snow", "around"],
    ["a plain grey background", "around"],
    ["Put a cork in the bottle", "new"]
  ] as const)("takes %j as asking for %s", (words, way) => assert.strictEqual(wayOf(words), way))
})

describe("wishesIn", () => {
  it.each([
    ["Make it black, navy and sand", ["Make it black", "Make it navy", "Make it sand"]],
    [
      "Make the straps dark green, forest green, or red",
      ["Make the straps dark green", "Make the straps forest green", "Make the straps red"]
    ],
    [
      "Make the bottle red, dark blue, bottle green",
      ["Make the bottle red", "Make the bottle dark blue", "Make the bottle bottle green"]
    ],
    ["Make the red bottle dark blue, white", ["Make the red bottle dark blue", "Make the red bottle white"]],
    ["Make the small bottle red, dark blue", ["Make the small bottle red", "Make the small bottle dark blue"]],
    ["Make a bottle red, bottle green", ["Make a bottle red", "Make a bottle bottle green"]],
    ["Make it black and white", ["Make it black and white"]],
    ["Make the laces cream, and a little shorter", ["Make the laces cream, and a little shorter"]],
    ["Make it leather, black", ["Make it leather, black"]],
    ["Make it navy,", ["Make it navy,"]]
  ] as const)("reads %j", (words, wishes) =>
    assert.deepStrictEqual(
      Array.map(wishesIn(words), (wish) => wish.words),
      [...wishes]
    )
  )
})

describe("saysNothing", () => {
  it.each(["", "Make ", "Put it on ", "put it"])("finds nothing in %j", (words) => assert.isTrue(saysNothing(words)))
  it.each(["Make it red", "Put it on ice"])("finds something in %j", (words) => assert.isFalse(saysNothing(words)))
})
