import { Array } from "effect"
import { idea } from "./idea.ts"
import { riding, Wire, wireId } from "./laid.ts"
import { Canvas, Card, Dot, Node, Picture, Place, Words } from "../../diagram/shapes.ts"

const texts = [
  { text: "a red sailboat", picture: "sail" },
  { text: "hot-air balloons", picture: "balloons" },
  { text: "a ringed planet", picture: "planet" }
] as const

/** Three texts go through the same workflow, and three pictures come out. */
export const runASavedWorkflow = idea(
  "Three texts go through one workflow, and three pictures come out",
  { width: 400, height: 220 },
  [[260, 80], 380, [320, 60], 300, [280, 40], 300, [280, 0]],
  (step) => {
    const run = Math.floor((step - 1) / 2)
    const isIn = step % 2 === 0 && step > 0
    return [
      ...Canvas("canvas", { x: 150, y: 0, width: 250, height: 220 }),
      ...Array.flatMap(texts, ({ text }, row) => {
        const y = 23 + row * 61
        const wire = wireId([`text ${row}`, "right"], "prompt/in CONDITIONING")
        const isLit = row === run && step < 6
        return [
          Card(
            `text ${row}`,
            { x: 14, y, width: 118, height: 36 },
            { stroke: isLit ? "words" : "line", wide: isLit ? 1.75 : 1.25 }
          ),
          Words(`words ${row}`, { x: 25, y: y + 22 }, text),
          Wire([`text ${row}`, "right"], "prompt/in CONDITIONING", "plain", { opacity: isLit ? 1 : 0.55 }),
          riding(
            Dot(`pulse ${row}`, { x: 0, y: 0 }, 4, { fill: "bright", opacity: row === run && step % 2 === 1 ? 1 : 0 }),
            wire,
            row < run || (row === run && step % 2 === 1) || isIn ? 1 : 0
          )
        ]
      }),
      ...Node(
        "prompt",
        { x: 180, y: 76, width: 62, height: 56 },
        { takes: ["CONDITIONING"], gives: "CONDITIONING", fields: 2, done: isIn ? 1 : 0 }
      ),
      ...Node(
        "sampler",
        { x: 264, y: 82, width: 62, height: 78 },
        { takes: ["CONDITIONING"], gives: "IMAGE", fields: 4, done: isIn ? 1 : 0 }
      ),
      Wire("prompt/out", "sampler/in CONDITIONING", "CONDITIONING/night"),
      ...Array.flatMap(texts, ({ picture }, row) => {
        const box = { x: 344, y: 18 + row * 69, width: 44, height: 44 }
        const isMade = step >= 2 * row + 2
        return [
          Place(`place ${row}`, box, { opacity: isMade ? 0 : 1 }),
          Wire("sampler/out", [`place ${row}`, "left"], "IMAGE/night", { opacity: isMade ? 1 : 0.25 }),
          Picture(`picture ${row}`, box, `small/${picture}.webp`, { opacity: isMade ? 1 : 0 })
        ]
      })
    ]
  }
)
