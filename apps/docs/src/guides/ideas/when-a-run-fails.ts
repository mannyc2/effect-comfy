import { idea } from "./idea.ts"
import { Wire } from "./laid.ts"
import { Canvas, Code, Node, Rect, Words } from "../../diagram/shapes.ts"

/** A node breaks, and the error that the program gets says which and why. */
export const whenARunFails = idea(
  "A node breaks, and the program gets an error that says which and why",
  { width: 300, height: 176 },
  [[260, 120], 280, 480, [220, 200], [520, 0]],
  (step) => {
    const [isBroken, isTold] = [step >= 3, step >= 4]
    const sampler = { x: 202, y: 24, width: 80, height: 76 }
    const error = isTold ? { x: 12, y: 100, width: 112, height: 58 } : { x: 186, y: 34, width: 112, height: 58 }
    const opacity = isTold ? 1 : 0
    return [
      ...Canvas("canvas", { x: 108, y: 0, width: 192, height: 176 }),
      ...Code("line 0", { x: 14, y: 30 }, [[18], [42]]),
      ...Code("line 1", { x: 14, y: 47 }, [[32], [26]]),
      ...Code("line 2", { x: 14, y: 64 }, [[24], [18]]),
      ...Node(
        "model",
        { x: 126, y: 32, width: 52, height: 46 },
        { gives: "MODEL", fields: 2, done: step >= 1 ? 1 : 0 }
      ),
      ...Node("sampler", sampler, {
        title: "KSampler",
        takes: ["MODEL"],
        gives: "LATENT",
        fields: 4,
        done: step >= 2 ? 0.6 : 0,
        edge: isBroken ? "alarm" : "head"
      }),
      Rect("broken", sampler, { fill: "alarm", radius: 6, opacity: isBroken ? 0.3 : 0 }),
      Wire("model/out", "sampler/in MODEL", "MODEL/night"),
      Wire(["sampler", "bottom"], ["error", "right"], "alarm", { opacity }),
      Rect("error", error, { fill: "wrong-ground", stroke: "wrong", wide: 1.25, radius: 7, opacity }),
      Words("error node", { x: error.x + 13, y: error.y + 25 }, "KSampler", { weight: 700, opacity }),
      Words("error text", { x: error.x + 13, y: error.y + 42 }, "out of memory", { fill: "wrong", opacity })
    ]
  }
)
