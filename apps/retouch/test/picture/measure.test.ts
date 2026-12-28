import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { lay } from "../../src/picture/compose.ts"
import { edge, elsewhere, kept, outside } from "../../src/picture/measure.ts"
import { type Colour, matte, noise, picture, plus } from "./made.ts"

const cloth: Colour = [90, 110, 95]
const tan: Colour = [185, 125, 80]
const black: Colour = [48, 45, 46]
const thread: Colour = [225, 220, 205]

// A strap on cloth, with a white seam along both sides and a fold across.
const width = 240
const height = 180
const strap = matte(width, height, (x) => 30.5 - Math.abs(x - 120))
const seam = (x: number, y: number) => Math.abs(Math.abs(x - 120) - 22) < 2 && y % 14 < 9
const fold = (y: number) => -30 * Math.exp(-(((y - 90) / 4) ** 2))
const onStrap = (x: number, y: number, leather: Colour): Colour =>
  seam(x, y) ? thread : plus(leather, (fold(y) * leather[0]) / 185)

const photo = picture(width, height, (x, y) =>
  plus(Math.abs(x - 120) < 30 ? onStrap(x, y, tan) : cloth, 6 * noise(x, y))
)

// What a model makes of it: all of it anew, so with grain of its own, and all of it
// bluer than the photo. `strapAt` and `clothAt` say what it drew.
const drawn = (strapAt: (x: number, y: number) => Colour, clothAt = (_x: number, _y: number): Colour => cloth) =>
  picture(width, height, (x, y) => {
    const [r, g, b] = Math.abs(x - 120) < 30 ? strapAt(x, y) : clothAt(x, y)
    const grain = 5 * noise(x, y, 1)
    return [r - 8 + grain, g - 3 + grain, b + 6 + grain]
  })

const recolour = drawn((x, y) => onStrap(x, y, black))

// How far the lightness of two pictures goes up and down together in the plain leather,
// from -1 to 1.
const together = (one: Uint8ClampedArray, other: Uint8ClampedArray): number => {
  let [count, a, b, aa, bb, ab] = [0, 0, 0, 0, 0, 0]
  for (let y = 110; y < 170; y++) {
    for (let x = 114; x < 126; x++) {
      const at = (y * width + x) * 4
      const own = one[at]! + one[at + 1]! + one[at + 2]!
      const its = other[at]! + other[at + 1]! + other[at + 2]!
      count++
      a += own
      b += its
      aa += own * own
      bb += its * its
      ab += own * its
    }
  }
  return (ab - (a * b) / count) / Math.sqrt((aa - (a * a) / count) * (bb - (b * b) / count))
}

describe("outside", () => {
  it.effect("says how far beyond the part a change reaches", () =>
    Effect.sync(() => {
      const narrow = matte(width, height, (x) => 20.5 - Math.abs(x - 120))
      const wide = matte(width, height, (x) => 26.5 - Math.abs(x - 120))
      const laid = lay({ photo, tried: recolour, matte: wide, surface: "try", match: false })
      assert.strictEqual(outside(photo, laid, wide).reach, 0)
      const { different, reach } = outside(photo, laid, narrow)
      assert.isAbove(different, 0)
      assert.closeTo(reach, 6, 1)
    })
  )
})

describe("the photo's own surface", () => {
  it.effect("has the try's colour and the photo's grain", () =>
    Effect.sync(() => {
      const laid = lay({ photo, tried: recolour, matte: strap, surface: "photo", match: true })
      const middle = (140 * width + 120) * 4
      assert.closeTo(laid.data[middle]!, black[0], 6)
      assert.closeTo(laid.data[middle + 2]!, black[2], 6)
      assert.isAbove(together(photo.data, laid.data), 0.95)
      assert.isBelow(together(photo.data, recolour.data), 0.2)
    })
  )
})

describe("kept", () => {
  it.effect("is high when only the colour changed, and low when seams and folds are gone", () =>
    Effect.sync(() => {
      assert.isAbove(kept(photo, recolour, strap).share, 0.9)
      assert.lengthOf(kept(photo, recolour, strap).spots, 0)
      const woven = kept(
        photo,
        drawn((x, y) => plus(black, 25 * Math.sin((x + y) / 4))),
        strap
      )
      assert.isBelow(woven.share, 0.3)
      assert.isAtLeast(woven.spots.length, 1)
    })
  )
})

describe("elsewhere", () => {
  it.effect("finds what was redrawn beside the part, and nothing in a clean run", () =>
    Effect.sync(() => {
      assert.lengthOf(elsewhere(photo, recolour, strap), 0)
      const shadow = drawn(
        (x, y) => onStrap(x, y, black),
        (x, y) => plus(cloth, Math.hypot(x - 40, y - 60) < 18 ? -35 : 0)
      )
      const [found, ...more] = elsewhere(photo, shadow, strap)
      assert.lengthOf(more, 0)
      assert.closeTo(found!.x + found!.width / 2, 40, 4)
      assert.closeTo(found!.y + found!.height / 2, 60, 4)
      assert.closeTo(found!.strength, 35, 8)
    })
  )
})

describe("edge", () => {
  it.effect("shows a step in even cloth, and none once the shift is taken off", () =>
    Effect.sync(() => {
      const wide = matte(width, height, (x) => (50 - Math.abs(x - 120)) / 4)
      const laid = (match: boolean) => lay({ photo, tried: recolour, matte: wide, surface: "try", match })
      assert.isUndefined(edge({ photo, tried: recolour, laid: laid(true), matte: wide }))
      const shows = edge({ photo, tried: recolour, laid: laid(false), matte: wide })
      assert.closeTo(shows!.strength, Math.hypot(8, 3, 6) / Math.sqrt(3), 1.5)
    })
  )
})
