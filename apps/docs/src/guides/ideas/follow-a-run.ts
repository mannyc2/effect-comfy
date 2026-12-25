import { Array } from "effect"
import { idea } from "./idea.ts"
import { Canvas, Picture, Rect, Words } from "../../diagram/shapes.ts"

const heard = [1, 5, 10, 15, 20] as const
const count = 20

/** The picture gets clearer with each step, and the program hears of it. */
export const followARun = idea(
  "A picture gets clearer with each step that the program hears of",
  { width: 300, height: 176 },
  [[260, 60], ...Array.map(heard, () => [340, 60] as const), [260, 0]],
  (step) => {
    const last = heard[Math.min(step, heard.length) - 1] ?? 0
    return [
      ...Canvas("canvas", { x: 88, y: 0, width: 212, height: 176 }),
      ...Array.flatMap(heard, (number, index) => {
        const isHere = step > index
        const isLast = index === heard.length - 1
        const box = { x: 102 + index * 27.5 - (isHere ? 0 : 16), y: 28, width: 74, height: 74 }
        const opacity = isHere ? 1 : 0
        return [
          Words(`heard ${number}`, { x: 16, y: 42 + index * 25 + (isHere ? 0 : 6) }, `Step ${number}`, {
            opacity,
            weight: isLast ? 700 : 500,
            fill: isLast ? "words" : "quiet"
          }),
          // Keeps it apart from the one before.
          Rect(
            `edge ${number}`,
            { x: box.x - 2.5, y: box.y - 2.5, width: box.width + 5, height: box.height + 5 },
            { fill: "night", radius: 7, opacity }
          ),
          Picture(`picture ${number}`, box, isLast ? "small/flowers.webp" : `previews/flowers-${index + 1}.jpg`, {
            opacity
          })
        ]
      }),
      ...Array.flatMap(
        Array.makeBy(count, (index) => index),
        (index) => {
          const box = { x: 102 + index * 9.25, y: 126, width: 6.5, height: 20 }
          return [
            Rect(`step ${index}`, box, { fill: "node", radius: 2 }),
            Rect(`done ${index}`, box, { fill: "LATENT/night", radius: 2, opacity: index < last ? 1 : 0 })
          ]
        }
      )
    ]
  }
)
