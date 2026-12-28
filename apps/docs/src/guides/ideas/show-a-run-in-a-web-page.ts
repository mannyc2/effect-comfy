import { Array, Option } from "effect"
import { idea } from "./idea.ts"
import { Wire } from "./laid.ts"
import { Canvas, Card, Dot, Node, Picture, Place, Program, Rect } from "../../diagram/shapes.ts"

/** How far the run is at each step, which the bar in the page says too. */
const shares = [0, 0, 0.3, 0.65, 1] as const

/** A press on a button in the page, and the bar there goes as far as ComfyUI is, until the picture comes. */
export const showARunInAWebPage = idea(
  "A bar in a web page fills as ComfyUI works, and then the picture is there",
  { width: 300, height: 176 },
  [
    [260, 160],
    [420, 60],
    [420, 60],
    [420, 60],
    [420, 0]
  ],
  (step) => {
    const share = Option.getOrElse(Array.get(shares, step), () => 0)
    const [isAsked, isDone] = [step >= 1, share === 1]
    const picture = { x: 25, y: 74, width: 82, height: 76 }
    return [
      ...Canvas("canvas", { x: 204, y: 0, width: 96, height: 176 }),
      Card("page", { x: 12, y: 12, width: 108, height: 152 }, { radius: 8 }),
      Dot("page dot one", { x: 24, y: 23 }, 2.2, { fill: "line" }),
      Dot("page dot two", { x: 32, y: 23 }, 2.2, { fill: "line" }),
      Rect("field", { x: 25, y: 34, width: 54, height: 13 }, { fill: "faint", radius: 3 }),
      Rect(
        "button",
        { x: 84, y: 34, width: 23, height: 13 },
        { fill: isAsked && !isDone ? "line" : "words", radius: 3 }
      ),
      Rect("bar", { x: 25, y: 56, width: 82, height: 7 }, { fill: "faint", radius: 3.5 }),
      Rect("done", { x: 25, y: 56, width: Math.max(share * 82, 1), height: 7 }, { fill: "words", radius: 3.5 }),
      Place("place", picture, { stroke: "line", opacity: isDone ? 0 : 1 }),
      Picture("picture", picture, "small/sail.webp", { opacity: isDone ? 1 : 0 }),
      Wire(["page", "right"], ["server", "left"], "plain", { opacity: isAsked ? 1 : 0.35 }),
      Wire(["server", "right"], ["prompt", "left"], "plain", { opacity: isAsked ? 1 : 0.35 }),
      ...Program("server", { x: 140, y: 57, width: 46, height: 62 }, { stroke: "words" }),
      ...Node("prompt", { x: 216, y: 70, width: 72, height: 36 }, { fields: 1, done: share })
    ]
  }
)
