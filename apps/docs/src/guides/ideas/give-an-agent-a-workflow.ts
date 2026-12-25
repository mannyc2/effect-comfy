import { idea } from "./idea.ts"
import { riding, Wire, wireId } from "./laid.ts"
import { Canvas, Card, Code, Dot, Node, Picture, Place, Rect, Words } from "../../diagram/shapes.ts"

/** Someone asks an agent for a picture. It calls the workflow as a tool, and shows what comes back. */
export const giveAnAgentAWorkflow = idea(
  "An agent calls a workflow as a tool",
  { width: 300, height: 176 },
  [[260, 80], [320, 120], [360, 60], 460, [420, 40], [380, 0]],
  (step) => {
    const [isAsked, isCalled, isDone, isBack] = [step >= 1, step >= 2, step >= 4, step >= 5]
    const call = { x: 14, y: isCalled ? 58 : 50, width: 116, height: 28 }
    return [
      ...Canvas("canvas", { x: 168, y: 0, width: 132, height: 176 }),
      Rect(
        "wish",
        { x: 42, y: isAsked ? 16 : 24, width: 112, height: 28 },
        { fill: "lit", radius: 10, opacity: isAsked ? 1 : 0 }
      ),
      Words("wish text", { x: 53, y: isAsked ? 34 : 42 }, "Paint me a boat", { opacity: isAsked ? 1 : 0 }),
      Card("call", call, { opacity: isCalled ? 1 : 0, stroke: isCalled && !isBack ? "words" : "line" }),
      ...Code("call text", { x: 25, y: call.y + 14 }, ["postcard", [34, "CONDITIONING/paper"]], {
        opacity: isCalled ? 1 : 0
      }),
      Place("place", { x: 14, y: 98, width: 64, height: 64 }, { stroke: "line", opacity: isCalled && !isBack ? 1 : 0 }),
      ...Node(
        "prompt",
        { x: 190, y: 28, width: 88, height: 44 },
        { title: "Text", takes: ["CONDITIONING"], gives: "CONDITIONING", fields: 1, done: step >= 3 ? 1 : 0 }
      ),
      ...Node(
        "sampler",
        { x: 190, y: 98, width: 88, height: 54 },
        { title: "Sampler", fields: 2, done: isDone ? 1 : 0 }
      ),
      Wire(["call", "right"], "prompt/in CONDITIONING", "CONDITIONING/night", { opacity: isCalled ? 1 : 0 }),
      Wire(["prompt", "bottom"], ["sampler", "top"], "CONDITIONING/night"),
      Wire(["sampler", "left"], ["place", "right"], "IMAGE/night", { opacity: isBack ? 1 : isCalled ? 0.3 : 0 }),
      riding(
        Dot("pulse", { x: 0, y: 0 }, 4, { fill: "bright", opacity: step === 3 ? 1 : 0 }),
        wireId(["call", "right"], "prompt/in CONDITIONING"),
        step >= 3 ? 1 : 0
      ),
      Picture("picture", { x: 14, y: 98, width: 64, height: 64 }, "small/sail.webp", { opacity: isBack ? 1 : 0 })
    ]
  }
)
