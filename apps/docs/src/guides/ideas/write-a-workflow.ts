import { Array, Option } from "effect"
import { idea } from "./idea.ts"
import { Wire } from "./laid.ts"
import { Canvas, Code, Node, Picture, Rect, type Type } from "../../diagram/shapes.ts"

const nodes = [
  { name: "UNETLoader", type: "MODEL" },
  { name: "CLIPTextEncode", type: "CONDITIONING" },
  { name: "EmptyLatentImage", type: "LATENT" }
] as const satisfies ReadonlyArray<{ readonly name: string; readonly type: Type }>

const rows = [48, 84, 120, 164] as const

/** Each line of the program becomes a node, and what it gives becomes a wire. */
export const writeAWorkflow = idea(
  "Each line of a program becomes a node",
  { width: 400, height: 220 },
  [
    [280, 100],
    [380, 40],
    [380, 40],
    [380, 60],
    [420, 20],
    [280, 120],
    [420, 0]
  ],
  (step) => {
    const isWritten = (row: number) => step > row
    const opacityOf = (row: number) => (isWritten(row) ? 1 : 0)
    /** From its line in the program to its place on the canvas. */
    const from = (row: number, box: { x: number; y: number; width: number; height: number }) =>
      isWritten(row) ? box : { ...box, x: 60, y: Option.getOrElse(Array.get(rows, row), () => 0) - 12, height: 24 }
    return [
      ...Canvas("canvas", { x: 172, y: 0, width: 228, height: 220 }),
      Rect(
        "cursor",
        {
          x: 0,
          y: Option.getOrElse(Array.get(rows, Math.min(Math.max(step - 1, 0), 3)), () => 0) - 13,
          width: 172,
          height: 26
        },
        { fill: "lit", radius: 0, opacity: step > 0 && step < 5 ? 1 : 0 }
      ),
      ...Array.flatMap(nodes, ({ name, type }, row) =>
        Code(
          `line ${row}`,
          { x: 16, y: Option.getOrElse(Array.get(rows, row), () => 0) },
          [[22, `${type}/paper`], name],
          { opacity: opacityOf(row) }
        )
      ),
      ...Code(
        "line 3",
        { x: 16, y: rows[3] },
        ["KSampler", ...Array.map(nodes, ({ type }) => [16, `${type}/paper`] as const)],
        { opacity: opacityOf(3) }
      ),
      ...Array.flatMap(nodes, ({ type }, row) =>
        Node(`node ${row}`, from(row, { x: 192, y: 22 + row * 62, width: 72, height: 48 }), {
          gives: type,
          fields: 2,
          opacity: opacityOf(row)
        })
      ),
      ...Node("sampler", from(3, { x: 304, y: 44, width: 80, height: 130 }), {
        takes: ["MODEL", "CONDITIONING", "LATENT"],
        opacity: opacityOf(3)
      }),
      ...Array.map(nodes, ({ type }, row) =>
        Wire(`node ${row}/out`, `sampler/in ${type}`, `${type}/night`, { opacity: step >= 5 ? 1 : 0 })
      ),
      Picture("picture", { x: 313, y: 101, width: 62, height: 62 }, "small/cabin.webp", { opacity: step >= 6 ? 1 : 0 })
    ]
  }
)
