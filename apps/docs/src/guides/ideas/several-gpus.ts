import { Array } from "effect"
import { idea } from "./idea.ts"
import { Wire } from "./laid.ts"
import { Canvas, Card, Cross, Picture, Place, Program, Words } from "../../diagram/shapes.ts"

const place = (server: number, index: number) => ({
  x: 194 + index * 31,
  y: 19 + server * 53,
  width: 26,
  height: 26
})

/** The work goes to several servers. One of them goes away, and another one takes over what it had. */
export const severalGpus = idea(
  "One of three servers goes away, and another one takes over its work",
  { width: 300, height: 176 },
  [
    [280, 200],
    [340, 260],
    [640, 100],
    [300, 0]
  ],
  (step) => {
    const [isAway, isMoved] = [step >= 1, step >= 2]

    return [
      ...Program("program", { x: 16, y: 52, width: 72, height: 72 }),
      ...Array.flatMap(["gpu-0", "gpu-1", "gpu-2"], (name, server) => {
        const isGone = server === 1 && isAway
        const box = { x: 142, y: 9 + server * 53, width: 146, height: 46 }
        return [
          Card(`${name} gone`, box, { radius: 8, dash: [4, 3], opacity: isGone ? 1 : 0 }),
          ...Canvas(name, box, { radius: 8, opacity: isGone ? 0 : 1 }),
          Words(`${name} name`, { x: 152, y: box.y + 27 }, name, {
            isCode: true,
            size: 10.5,
            fill: isGone ? "quiet" : "bright"
          }),
          Wire(["program", "right"], [name, "left"], "plain", { opacity: isGone ? 0.35 : 1 })
        ]
      }),
      Cross("cross", { x: 118, y: 87 }, { opacity: isAway ? 1 : 0 }),
      Place("free 0", place(0, 2)),
      Place("free 2", place(2, 2), { opacity: isMoved ? 0 : 1 }),
      Picture("one", place(0, 0), "small/flowers.webp"),
      Picture("two", place(0, 1), "small/desert.webp"),
      Picture("three", place(2, 0), "small/autumn.webp"),
      Picture("four", place(2, 1), "small/bottle.webp"),
      Picture("five", isMoved ? place(2, 2) : place(1, 0), "small/sail.webp")
    ]
  }
)
