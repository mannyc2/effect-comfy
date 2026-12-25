import { Array } from "effect"
import { idea } from "./idea.ts"
import { riding, Wire, wireId } from "./laid.ts"
import { Canvas, Node, Picture, Place, Rect } from "../../diagram/shapes.ts"

const pieces = 4

/** A small picture goes in by its name, and comes back large, in pieces. */
export const imagesAndFiles = idea(
  "A picture goes in, and comes back larger, piece by piece",
  { width: 300, height: 176 },
  [[260, 100], [520, 40], 260, 380, ...Array.makeBy(pieces, () => 170), [200, 0]],
  (step) => {
    const wire = wireId(["small", "right"], "load/in IMAGE")
    const large = { x: 18, y: 78, width: 82, height: 82 }
    const isBack = step >= 4
    return [
      ...Canvas("canvas", { x: 150, y: 0, width: 150, height: 176 }),
      Picture("small", { x: 18, y: 18, width: 44, height: 44 }, "small/cabin.webp"),
      Place("place", large, { stroke: "line" }),
      ...Node(
        "load",
        { x: 182, y: 24, width: 94, height: 38 },
        { title: "cabin.png", takes: ["IMAGE"], fields: 1, gives: "IMAGE", done: step >= 2 ? 1 : 0 }
      ),
      ...Node(
        "scale",
        { x: 182, y: 96, width: 94, height: 56 },
        { title: "Upscale", fields: 2, done: step >= 3 ? 1 : 0 }
      ),
      Wire(["small", "right"], "load/in IMAGE", "IMAGE/night"),
      Wire(["load", "bottom"], ["scale", "top"], "IMAGE/night"),
      Wire(["scale", "left"], ["place", "right"], "IMAGE/night", { opacity: isBack ? 1 : 0.35 }),
      riding(
        Picture("sent", { x: 0, y: 0, width: 26, height: 26 }, "small/cabin.webp", { opacity: step === 1 ? 1 : 0 }),
        wire,
        step >= 1 ? 1 : 0
      ),
      Picture("large", large, "small/cabin.webp", { opacity: isBack ? 1 : 0 }),
      // What hasn't come yet.
      ...Array.makeBy(pieces, (index) =>
        Rect(
          `piece ${index}`,
          {
            x: large.x,
            y: large.y + (index * large.height) / pieces,
            width: large.width,
            height: large.height / pieces + 0.5
          },
          { fill: "faint", radius: 0, opacity: isBack && step - 4 < index ? 1 : 0 }
        )
      )
    ]
  }
)
