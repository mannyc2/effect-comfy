import { Array } from "effect"
import { idea } from "./idea.ts"
import { Canvas, Card, Picture, Place, Rect, Words } from "../../diagram/shapes.ts"

/** How wide each line of the prompt is, below the first words that it was given. */
const lines = [118, 104, 122, 88, 112, 60] as const

/** A few words become a prompt as long as the model wants it, and that a picture. */
export const writeAPrompt = idea(
  "A few words become a long prompt, and that a picture",
  { width: 300, height: 165 },
  [
    [260, 80],
    [420, 120],
    [520, 200],
    [460, 0]
  ],
  (step) => {
    const [isAsked, isWritten, isDone] = [step >= 1, step >= 2, step >= 3]
    return [
      ...Canvas("canvas", { x: 168, y: 0, width: 132, height: 165 }),
      Rect(
        "wish",
        { x: 14, y: isAsked ? 14 : 22, width: 112, height: 28 },
        { fill: "lit", radius: 10, opacity: isAsked ? 1 : 0 }
      ),
      Words("wish text", { x: 25, y: isAsked ? 32 : 40 }, "a red sailboat", { opacity: isAsked ? 1 : 0 }),
      Card("prompt", { x: 14, y: 54, width: 140, height: 99 }, { opacity: isAsked ? 1 : 0.4 }),
      ...Array.map(lines, (width, index) =>
        Rect(
          `line ${index}`,
          { x: 23, y: 66 + index * 14, width: isWritten ? width : 0, height: 6 },
          { fill: index === 0 ? "words" : "faint", radius: 3, opacity: isWritten ? 1 : 0 }
        )
      ),
      Place("place", { x: 184, y: 32, width: 100, height: 100 }),
      Picture("picture", { x: 184, y: 32, width: 100, height: 100 }, "sail.webp", { opacity: isDone ? 1 : 0 })
    ]
  }
)
