import { Array, Option } from "effect"
import { idea } from "./idea.ts"
import { Wire } from "./laid.ts"
import { Canvas, Card, Dot, Node, Picture, Place, Program, Rect } from "../../diagram/shapes.ts"

const people = ["blossom", "palms", "rainbow"] as const
/** How many of them have their picture, and how far the next one is. */
const progress = [0, 0, 1, 2, 2.4] as const

/** Everybody asks at once. Your server has ComfyUI do one after the other, and each gets their own picture. */
export const shareOneComfyui = idea(
  "Three people ask at once, and each gets a picture in turn",
  { width: 300, height: 176 },
  [
    [260, 120],
    [460, 80],
    [560, 60],
    [560, 40],
    [420, 0]
  ],
  (step) => {
    const done = Option.getOrElse(Array.get(progress, step), () => 0)
    const isAsked = step >= 1
    return [
      ...Canvas("canvas", { x: 186, y: 0, width: 114, height: 176 }),
      ...Array.flatMap(people, (picture, row) => {
        const y = 14 + row * 52
        const share = Math.min(Math.max(done - row, 0), 1)
        const [isDone, isOn] = [share === 1, share > 0 && share < 1]
        const place = { x: 53, y: y + 7, width: 30, height: 30 }
        return [
          Card(`window ${row}`, { x: 12, y, width: 78, height: 44 }, { radius: 6 }),
          Dot(`window ${row} dot`, { x: 21, y: y + 10 }, 2, { fill: "line" }),
          Rect(`window ${row} bar`, { x: 19, y: y + 20, width: 27, height: 5 }, { fill: "faint", radius: 2.5 }),
          Rect(`window ${row} line`, { x: 19, y: y + 29, width: 18, height: 5 }, { fill: "faint", radius: 2.5 }),
          Place(`window ${row} place`, place, { stroke: "line", opacity: isDone ? 0 : 1 }),
          Picture(`window ${row} picture`, place, `small/${picture}.webp`, { opacity: isDone ? 1 : 0 }),
          Wire([`window ${row}`, "right"], ["server", "left"], "plain", {
            opacity: isAsked ? (isDone ? 0.35 : 1) : 0
          }),
          Wire(["server", "right"], [`prompt ${row}`, "left"], "plain", { opacity: isAsked ? (isOn ? 1 : 0.35) : 0 }),
          ...Node(
            `prompt ${row}`,
            { x: isAsked ? 208 : 186, y: y + 4, width: 78, height: 36 },
            { fields: 1, done: share, opacity: isAsked ? (isDone ? 0.55 : 1) : 0 }
          )
        ]
      }),
      ...Program("server", { x: 116, y: 57, width: 50, height: 62 }, { stroke: "words" })
    ]
  }
)
