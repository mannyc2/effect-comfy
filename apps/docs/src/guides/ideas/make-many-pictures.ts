import { Array } from "effect"
import { idea } from "./idea.ts"
import { Card, Cross, Dot, Picture, Place, Rect, Tick } from "../../diagram/shapes.ts"

/** Of each line in the list: how long it is, and its picture. One of them fails. */
const jobs = [
  [54, "storm"],
  [38, undefined],
  [60, "sail"],
  [46, "cabin"],
  [52, "desert"]
] as const

/** A list on the left is worked off, and the pictures come up on the right. One has a note in its place. */
export const makeManyPictures = idea(
  "A list is made one after the other, and one that fails has a note in its place",
  { width: 300, height: 176 },
  [[320, 160], ...Array.map(jobs, () => 150), [320, 0]],
  (step) => [
    Card("list", { x: 16, y: 20, width: 104, height: 136 }),
    ...Array.flatMap(jobs, ([length, picture], index) => {
      const y = 40 + index * 24
      const isOver = step > index
      const place = { x: 142 + (index % 3) * 50, y: 36 + Math.floor(index / 3) * 56, width: 42, height: 42 }
      const mark = { x: 33, y }
      const ends = { opacity: isOver ? 1 : 0, wide: 2 }
      return [
        Dot(`wait ${index}`, mark, 2, { fill: "line", opacity: isOver ? 0 : 1 }),
        picture === undefined ? Cross(`end ${index}`, mark, ends) : Tick(`end ${index}`, mark, ends),
        Rect(`job ${index}`, { x: 47, y: y - 2.5, width: length, height: 5 }, { fill: "faint", radius: 2.5 }),
        Place(`place ${index}`, place, { opacity: isOver ? 0 : 1 }),
        ...(picture === undefined
          ? [
              Card(`note ${index}`, place, { opacity: isOver ? 1 : 0, radius: 6 }),
              ...Array.map([24, 18, 21], (wide, row) =>
                Rect(
                  `note ${index} ${row}`,
                  { x: place.x + 9, y: place.y + 12 + row * 8, width: wide, height: 3 },
                  { fill: "faint", radius: 1.5, opacity: isOver ? 1 : 0 }
                )
              )
            ]
          : [Picture(`picture ${index}`, place, `small/${picture}.webp`, { opacity: isOver ? 1 : 0 })])
      ]
    })
  ]
)
