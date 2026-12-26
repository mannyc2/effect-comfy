import { Array } from "effect"
import { idea } from "./idea.ts"
import { type Box, Canvas, Card, type Ink, Picture, Place, Rect, Words } from "../../diagram/shapes.ts"

const frame = { x: 196, y: 20, width: 180, height: 180 }

/** The two boxes of the guide's program, and where each is in the list beside the picture. */
const things = [
  { number: "1", words: "the sun", bbox: [430, 670, 550, 790], card: { x: 16, y: 50, width: 136, height: 54 } },
  { number: "2", words: "the boat", bbox: [515, 190, 870, 450], card: { x: 16, y: 116, width: 136, height: 54 } }
] as const

/** A box in the picture, from thousandths of it. */
const inFrame = ([top, left, bottom, right]: readonly [number, number, number, number]): Box => ({
  x: frame.x + (left * frame.width) / 1000,
  y: frame.y + (top * frame.height) / 1000,
  width: ((right - left) * frame.width) / 1000,
  height: ((bottom - top) * frame.height) / 1000
})

const Badge = (
  id: string,
  { x, y }: { readonly x: number; readonly y: number },
  number: string,
  look: { readonly fill: Ink; readonly words: Ink; readonly opacity?: number }
) => [
  Rect(id, { x, y, width: 18, height: 18 }, { fill: look.fill, radius: 4, opacity: look.opacity ?? 1 }),
  Words(`${id}/number`, { x: x + 9, y: y + 13.5 }, number, {
    size: 12.5,
    anchor: "middle",
    fill: look.words,
    opacity: look.opacity ?? 1
  })
]

/** Each thing in a list goes to its box, and the picture has it there. */
export const sayWhatGoesWhere = idea(
  "Each thing in a list has its box in the picture",
  { width: 400, height: 220 },
  [
    [280, 200],
    [480, 60],
    [480, 260],
    [460, 0]
  ],
  (step) => [
    ...Canvas("canvas", { x: 172, y: 0, width: 228, height: 220 }),
    Place("place", frame),
    Picture("picture", frame, "sail.webp", { opacity: step >= 3 ? 1 : 0 }),
    ...Array.flatMap(things, ({ bbox, card, number, words }, index) => {
      const isPlaced = step > index
      const inCard = { x: card.x + 42, y: card.y + 34, width: 72, height: 6 }
      const box = isPlaced ? inFrame(bbox) : inCard
      return [
        Card(`card ${number}`, card),
        ...Badge(`entry ${number}`, { x: card.x + 12, y: card.y + 11 }, number, { fill: "words", words: "ours" }),
        Words(`words ${number}`, { x: card.x + 42, y: card.y + 25 }, words, { size: 14.5 }),
        Rect(`numbers ${number}`, inCard, { fill: "faint", radius: 3 }),
        Rect(`box ${number}`, box, { stroke: "bright", wide: 2, radius: 2, opacity: isPlaced ? 1 : 0 }),
        ...Badge(`badge ${number}`, { x: box.x, y: box.y - 18 }, number, {
          fill: "bright",
          words: "night",
          opacity: isPlaced ? 1 : 0
        })
      ]
    })
  ]
)
