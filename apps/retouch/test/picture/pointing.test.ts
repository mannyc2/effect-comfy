import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Gesture, Matte } from "../../src/picture/Picture.ts"
import { fine, point, prepare } from "../../src/picture/pointing.ts"
import { resize } from "../../src/picture/region.ts"
import { type Colour, noise, picture, plus } from "./made.ts"

const leather: Colour = [170, 85, 50]
const dark: Colour = [45, 40, 45]
const glaze: Colour = [130, 165, 160]

// Which share of the pixels that belong to a thing a matte takes, and how many it
// takes besides, as a share of the thing.
const compared = ({ data, width }: Matte, thing: (x: number, y: number) => boolean) => {
  let size = 0
  let taken = 0
  let besides = 0
  for (const [at, share] of data.entries()) {
    const is = thing(at % width, Math.floor(at / width))
    size += is ? 1 : 0
    taken += is && share > 127 ? 1 : 0
    besides += !is && share > 127 ? 1 : 0
  }
  return { taken: taken / size, besides: besides / size }
}

const gesture = (kind: Gesture["kind"], radius: number, points: Gesture["points"], take = true): Gesture => ({
  kind,
  take,
  points,
  radius
})

// A lace that winds across leather, just under five pixels wide.
const laceAt = (x: number) => 60 + 25 * Math.sin(x / 25)
const lace = (x: number, y: number) => x > 20 && x < 180 && Math.abs(y - laceAt(x)) < 2.4

// Two round things that touch at x = 90. They are darker towards their sides, which
// is all that parts them.
const first = (x: number, y: number) => Math.hypot(x - 60, (y - 60) / 1.5) < 30
const second = (x: number, y: number) => Math.hypot(x - 121, (y - 60) / 1.5) < 30
const round = (x: number) => -45 * (Math.abs(x) / 30) ** 3

const bag = (x: number, y: number) => x > 50 && x < 130 && y > 30 && y < 100
const strap = (x: number, y: number) => bag(x, y) && Math.abs(x - 90) < 5
const cloth: Colour = [70, 85, 75]

const disc = (x: number, y: number) => Math.hypot(x - 300, y - 250) < 160.5

// A vase that is dark in the middle. Its sides are as bright as the vases around it, and only a faint line parts them.
const vaseAt = (x: number, y: number) => Math.hypot((x - 120) / 42, (y - 85) / 58)
const vase = (x: number, y: number) => vaseAt(x, y) < 1
const glint = (x: number) => 80 * Math.exp(-(((x - 130) / 14) ** 2))
const glazed = (x: number, y: number) => {
  const from = vaseAt(x, y)
  return from > 0.97 && from < 1.03 ? -40 : from < 1 ? -75 * Math.max(0, 1 - from ** 2) : 0
}

// Two spots on one sheet, far apart. They are so small that the whole sheet would cost next to nothing.
const left = (x: number, y: number) => Math.hypot(x - 50, y - 60) < 14
const right = (x: number, y: number) => Math.hypot(x - 150, y - 60) < 14
const over = (x: number): Gesture["points"] => [
  [x - 9, 60],
  [x + 9, 60]
]

describe("point", () => {
  it.effect("takes a lace of four pixels from a loose rub with a brush of twenty", () =>
    Effect.sync(() => {
      const ground = prepare(picture(200, 120, (x, y) => plus(lace(x, y) ? dark : leather, 5 * noise(x, y) + x / 10)))
      const rubbed = Array.from({ length: 33 }, (_, step) => {
        const x = 20 + 5 * step
        return [x, laceAt(x) + 4 * Math.sin(step)] as const
      })
      const { besides, taken } = compared(point(ground, [gesture("rub", 10, rubbed)]), (x, y) => lace(x, y))
      assert.isAbove(taken, 0.9)
      assert.isBelow(besides, 0.25)
    })
  )

  it.effect("takes one of two things of the same colour that touch", () =>
    Effect.sync(() => {
      const ground = prepare(
        picture(180, 120, (x, y) => {
          const shade = first(x, y) ? round(x - 60) : second(x, y) ? round(x - 121) : -90
          return plus(glaze, shade + 3 * noise(x, y))
        })
      )
      const tapped = point(ground, [gesture("tap", 6, [[55, 50]])])
      assert.isAbove(compared(tapped, (x, y) => first(x, y)).taken, 0.95)
      assert.isBelow(compared(tapped, (x, y) => second(x, y)).taken, 0.02)
    })
  )

  it.effect("takes what is inside a loose line, and leaves out what is rubbed away again", () =>
    Effect.sync(() => {
      const ground = prepare(
        picture(180, 130, (x, y) => plus(strap(x, y) ? leather : bag(x, y) ? cloth : glaze, 5 * noise(x, y)))
      )
      const line = gesture("loop", 2, [
        [38, 20],
        [140, 16],
        [146, 112],
        [40, 115]
      ])
      const whole = compared(point(ground, [line]), (x, y) => bag(x, y))
      assert.isAbove(whole.taken, 0.98)
      assert.isBelow(whole.besides, 0.03)
      const without = point(ground, [
        line,
        gesture(
          "rub",
          9,
          [
            [91, 34],
            [88, 96]
          ],
          false
        )
      ])
      assert.isBelow(compared(without, (x, y) => strap(x, y)).taken, 0.05)
      assert.isAbove(compared(without, (x, y) => bag(x, y) && !strap(x, y)).taken, 0.97)
    })
  )
})

describe("point, on things that look like what is around them", () => {
  it.effect("takes all of a vase that a line goes around, though its sides look like the vases next to it", () =>
    Effect.sync(() => {
      const ground = prepare(picture(240, 170, (x, y) => plus(glaze, glazed(x, y) + 3 * noise(x, y))))
      const line = Array.from({ length: 40 }, (_, step) => {
        const turn = (step / 40) * 2 * Math.PI
        return [120 + 50 * Math.cos(turn), 85 + 66 * Math.sin(turn)] as const
      })
      const { besides, taken } = compared(point(ground, [gesture("loop", 3, line)]), (x, y) => vase(x, y))
      assert.isAbove(taken, 0.97)
      // The line between them is a twentieth of the vase itself.
      assert.isBelow(besides, 0.08)
    })
  )

  it.effect("takes all of a thing larger than the brush, though the rub goes over a glint on it", () =>
    Effect.sync(() => {
      const ground = prepare(
        picture(240, 170, (x, y) => plus(vase(x, y) ? leather : glaze, (vase(x, y) ? glint(x) : 0) + 3 * noise(x, y)))
      )
      const rub = Array.from({ length: 20 }, (_, step) => [95 + 2.6 * step, 100 - 1.5 * step] as const)
      const { besides, taken } = compared(point(ground, [gesture("rub", 5, rub)]), (x, y) => vase(x, y))
      assert.isAbove(taken, 0.95)
      assert.isBelow(besides, 0.05)
    })
  )
})

describe("fine", () => {
  it.effect("takes away only what is under the brush, and leaves the rest of a small part", () =>
    Effect.sync(() => {
      const ground = prepare(
        picture(200, 120, (x, y) => plus(left(x, y) || right(x, y) ? dark : leather, 4 * noise(x, y)))
      )
      const both = [gesture("rub", 7, over(50)), gesture("rub", 7, over(150))]
      assert.isAbove(compared(point(ground, both), (x, y) => right(x, y)).taken, 0.9)
      for (const away of [gesture("rub", 7, over(150), false), gesture("tap", 14, [[150, 60]], false)]) {
        const matte = point(ground, [...both, away])
        assert.isAbove(compared(matte, (x, y) => left(x, y)).taken, 0.9)
        assert.isBelow(compared(matte, (x, y) => right(x, y)).taken, 0.4)
      }
    })
  )

  it.effect("finds the edge in the full-size photo to a pixel", () =>
    Effect.sync(() => {
      const photo = picture(640, 480, (x, y) => plus(disc(x, y) ? leather : glaze, 6 * noise(x, y)))
      const ground = prepare(resize(photo, 160, 120))
      const matte = point(ground, [gesture("tap", 4, [[75, 62]])])
      const exact = fine(photo, matte, { x: 100, y: 50, width: 400, height: 400 })
      const { besides, taken } = compared(exact, (x, y) => disc(x + 100, y + 50))
      assert.isAbove(taken, 0.995)
      assert.isBelow(besides, 0.005)
    })
  )
})
