import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { changed } from "../../src/picture/changed.ts"
import { lay } from "../../src/picture/compose.ts"
import { outside } from "../../src/picture/measure.ts"
import { type Colour, matte, noise, picture, plus } from "./made.ts"

const cloth: Colour = [90, 110, 95]
const red: Colour = [180, 40, 50]

// A disc of cloth that the model made red. It also left everything a little
// warmer, more so at the right.
const inDisc = (x: number, y: number) => 20.5 - Math.hypot(x - 60, y - 45)
const disc = matte(120, 90, (x, y) => inDisc(x, y))
const photo = picture(120, 90, (x, y) => plus(cloth, 6 * noise(x, y)))
const shift = (x: number) => 4 + x / 15
const tried = picture(120, 90, (x, y) => {
  const [r, g, b] = Math.hypot(x - 60, y - 45) < 20 ? red : cloth
  return [r + shift(x), g + shift(x) / 2 + 3 * noise(x, y, 1), b - shift(x)]
})

// Where the pixel in the middle of the disc starts.
const middle = (45 * 120 + 60) * 4

describe("lay", () => {
  it.effect("leaves every byte outside the part as it was", () =>
    Effect.sync(() => {
      const laid = lay({ photo, tried, matte: disc, surface: "try", match: true })
      assert.deepStrictEqual(outside(photo, laid, disc), {
        pixels: outside(photo, tried, disc).pixels,
        different: 0,
        most: 0,
        reach: 0
      })
      assert.isAbove(outside(photo, tried, disc).different, 5000)
    })
  )

  it.effect("takes the model's shift in colour off the part", () =>
    Effect.sync(() => {
      const shifted = lay({ photo, tried, matte: disc, surface: "try", match: false })
      assert.closeTo(shifted.data[middle]!, red[0] + shift(60), 1)
      const laid = lay({ photo, tried, matte: disc, surface: "try", match: true })
      assert.closeTo(laid.data[middle]!, red[0], 2)
      assert.closeTo(laid.data[middle + 2]!, red[2], 2)
    })
  )

  it.effect("puts what was drawn behind a cut-out, and leaves no dark rim in its soft edge", () =>
    Effect.sync(() => {
      // A white disc on nothing: where a file is see-through, its colour is often black.
      const cutOut = picture(120, 90, (x, y) => (inDisc(x, y) > 0 ? [240, 240, 240] : [0, 0, 0]))
      const own = matte(120, 90, (x, y) => inDisc(x, y))
      for (let at = 0; at < own.data.length; at++) {
        cutOut.data[at * 4 + 3] = own.data[at]!
      }
      const ground = matte(120, 90, (x, y) => 1 - inDisc(x, y))
      const wall = picture(120, 90, () => [200, 200, 200])
      const laid = lay({ photo: cutOut, tried: wall, matte: ground, surface: "try", match: false })
      assert.deepStrictEqual([...laid.data.subarray(0, 4)], [200, 200, 200, 255])
      assert.deepStrictEqual([...laid.data.subarray(middle, middle + 4)], [240, 240, 240, 255])
      for (let at = 0; at < own.data.length; at++) {
        assert.isAtLeast(laid.data[at * 4]!, 195)
      }
    })
  )
})

// A strap with a dark side to the right, and a cord that leaves it to the left.
const isStrap = (x: number) => x >= 80 && x < 120
const isSide = (x: number) => x >= 120 && x < 126
const isCord = (x: number, y: number) => x < 80 && Math.abs(y - 60) < 6

const drawn = (leather: Colour, side: Colour, seed: number) =>
  picture(240, 120, (x, y) =>
    plus(isStrap(x) ? leather : isSide(x) || isCord(x, y) ? side : cloth, 5 * noise(x, y, seed))
  )

describe("changed", () => {
  it.effect("follows what the try did, not the outline it was given", () =>
    Effect.sync(() => {
      // Someone pointed at the strap, and took some of the cloth beside it as well.
      const guess = matte(240, 120, (x) => (x >= 66 && x < 120 ? 1 : 0))
      const found = changed(drawn([185, 125, 80], [95, 60, 40], 0), drawn([48, 45, 46], [35, 33, 34], 1), guess)
      const at = (x: number, y: number) => found.data[y * 240 + x]
      assert.deepStrictEqual([at(70, 30), at(100, 30), at(123, 30), at(132, 30)], [0, 255, 255, 0])
      assert.strictEqual(at(58, 60), 0)
    })
  )
})
