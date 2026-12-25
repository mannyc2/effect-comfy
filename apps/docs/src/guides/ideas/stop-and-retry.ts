import { Array, Option } from "effect"
import { idea } from "./idea.ts"
import { riding, Wire, wireId } from "./laid.ts"
import { Canvas, Card, Code, Cross, Dot, Node, Picture, Place } from "../../diagram/shapes.ts"

const done = [0, 0.2, 0.4, 0.65, 1, 1] as const

/** The first call loses its line. The second one has the same id, and finds the prompt that is there. */
export const stopAndRetry = idea(
  "Two calls with one id, and one run",
  { width: 300, height: 176 },
  [[260, 120], 420, [260, 200], 480, 420, [380, 0]],
  (step) => {
    const [isAsked, isCut, isAgain, isDone] = [step >= 1, step >= 2, step >= 3, step >= 5]
    const wire = { opacity: isAsked && !isCut ? 1 : 0.5 }
    const [first, again] = [{ opacity: isCut ? 0.5 : 1 }, { opacity: isAgain ? 1 : 0 }]
    return [
      ...Canvas("canvas", { x: 140, y: 0, width: 160, height: 176 }),
      Card("first", { x: 14, y: 26, width: 96, height: 34 }, first),
      ...Code("first code", { x: 25, y: 43 }, ["run", "d919"], { size: 11, ...first }),
      Card("again", { x: 14, y: isAgain ? 108 : 100, width: 96, height: 34 }, again),
      ...Code("again code", { x: 25, y: isAgain ? 125 : 117 }, ["run", "d919"], { size: 11, ...again }),
      ...Node(
        "prompt",
        { x: 180, y: 42, width: 96, height: 46 },
        { title: "d919", fields: 1, done: Option.getOrElse(Array.get(done, step), () => 1) }
      ),
      Dot("here", { x: isCut ? 125 : 142, y: isCut ? 46 : 54 }, 0.5, { opacity: 0 }),
      Dot("there", { x: isCut ? 159 : 142, y: isCut ? 62 : 54 }, 0.5, { opacity: 0 }),
      Wire(["first", "right"], "here", "plain", wire),
      Wire("there", ["prompt", "left"], "plain", wire),
      Cross("cut", { x: 142, y: 54 }, { opacity: isCut ? 1 : 0, stroke: "alarm" }),
      Wire(["again", "right"], ["prompt", "left"], "plain", again),
      riding(
        Dot("pulse", { x: 0, y: 0 }, 4, { fill: "bright", opacity: step === 4 ? 1 : 0 }),
        wireId(["again", "right"], ["prompt", "left"]),
        step >= 4 ? 1 : 0
      ),
      Wire(["prompt", "bottom"], ["place", "top"], "IMAGE/night", { opacity: isDone ? 1 : 0.35 }),
      Place("place", { x: 205, y: 114, width: 46, height: 46 }, { opacity: isDone ? 0 : 1 }),
      Picture("picture", { x: 205, y: 114, width: 46, height: 46 }, "small/storm.webp", { opacity: isDone ? 1 : 0 })
    ]
  }
)
