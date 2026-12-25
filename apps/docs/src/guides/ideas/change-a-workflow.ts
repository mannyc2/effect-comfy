import { idea } from "./idea.ts"
import { riding, Wire, wireId } from "./laid.ts"
import { Canvas, Code, Dot, Node, Rect } from "../../diagram/shapes.ts"

/** A LoRA comes between the model and the sampler, and a line into the program. */
export const changeAWorkflow = idea(
  "A node comes between two others",
  { width: 400, height: 220 },
  [[300, 260], [420, 120], [520, 60], 300, 300, [200, 0]],
  (step) => {
    const [isHere, isIn] = [step >= 1, step >= 2]
    const opacity = isHere ? 1 : 0
    const line = (row: number) => 46 + row * 19 + (isHere && row > 2 ? 26 : 0)
    const pulse = (id: string, wire: string, at: number) =>
      riding(Dot(id, { x: 0, y: 0 }, 4, { fill: "bright", opacity: step === at ? 1 : 0 }), wire, step >= at ? 1 : 0)
    return [
      ...Canvas("canvas", { x: 132, y: 0, width: 268, height: 220 }),
      Rect(
        "band",
        { x: 0, y: isHere ? 93 : 103, width: 132, height: isHere ? 24 : 4 },
        { fill: "lit", radius: 0, opacity }
      ),
      ...Code("line 0", { x: 16, y: line(0) }, [[22, "MODEL/paper"], [52]]),
      ...Code("line 1", { x: 16, y: line(1) }, [[30], [18], [28]]),
      ...Code("line 2", { x: 16, y: line(2) }, [[22], [44]]),
      ...Code("line new", { x: 16, y: 105 }, ["LoraLoader", [22, "MODEL/paper"]], { opacity }),
      ...Code("line 3", { x: 16, y: line(3) }, [[38], [22, "MODEL/paper"]]),
      ...Code("line 4", { x: 16, y: line(4) }, [[26], [34], [14]]),
      ...Code("line 5", { x: 16, y: line(5) }, [[48]]),
      ...Node(
        "model",
        { x: 148, y: 74, width: 64, height: 66 },
        { title: "Model", gives: "MODEL", fields: 3, done: step >= 3 ? 1 : 0 }
      ),
      ...Node(
        "sampler",
        { x: 320, y: 60, width: 64, height: 98 },
        { title: "Sampler", takes: ["MODEL"], gives: "LATENT", fields: 6, done: step >= 5 ? 1 : 0 }
      ),
      ...(isIn
        ? [Wire("model/out", "lora/in MODEL", "MODEL/night"), Wire("lora/out", "sampler/in MODEL", "MODEL/night")]
        : [Wire("model/out", "sampler/in MODEL", "MODEL/night")]),
      ...Node(
        "lora",
        { x: 234, y: isIn ? 86 : 12, width: 64, height: 54 },
        {
          title: "LoRA",
          takes: ["MODEL"],
          gives: "MODEL",
          fields: 2,
          edge: "MODEL/night",
          done: step >= 4 ? 1 : 0,
          opacity
        }
      ),
      ...(isIn
        ? [
            pulse("pulse in", wireId("model/out", "lora/in MODEL"), 3),
            pulse("pulse out", wireId("lora/out", "sampler/in MODEL"), 4)
          ]
        : [])
    ]
  }
)
