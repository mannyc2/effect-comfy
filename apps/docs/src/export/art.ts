/** The small pictures on what there is to choose. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import type { Arrangement, SizeName } from "./Settings.ts"

type Box = readonly [x: number, y: number, width: number, height: number]

const nodes: Readonly<Record<Arrangement, ReadonlyArray<Box>>> = {
  tidy: [
    [2, 4, 9, 8],
    [2, 16, 9, 6],
    [16, 4, 9, 6],
    [16, 13, 9, 9],
    [30, 4, 12, 18]
  ],
  steps: [
    [1, 9, 7, 8],
    [12, 9, 7, 8],
    [23, 9, 7, 8],
    [34, 9, 9, 8]
  ],
  rows: [
    [3, 2, 9, 9],
    [17, 2, 9, 9],
    [31, 2, 9, 9],
    [3, 15, 9, 9],
    [17, 15, 9, 9]
  ],
  cards: [
    [2, 2, 12, 10],
    [16, 2, 12, 6],
    [30, 2, 12, 14],
    [2, 14, 12, 10],
    [16, 10, 12, 14],
    [30, 18, 12, 6]
  ],
  saved: [
    [1, 11, 8, 7],
    [12, 3, 10, 5],
    [14, 12, 7, 10],
    [27, 7, 7, 12],
    [37, 2, 6, 6]
  ]
}

const wires: Readonly<Record<Arrangement, string>> = {
  tidy: "M11 7h5M11 19c3 0 2-2 5-2M25 7h5M25 17h5",
  steps: "M8 13h4M19 13h4M30 13h4",
  rows: "M12 6h5M26 6h5M40 6c3 0 3 7 0 7H4c-3 0-3 6-1 6M12 19h5",
  cards: "",
  saved: "M9 14c4 0 0-9 3-9M9 15c3 0 2 2 5 2M22 5c4 0 1 6 5 6M21 17c3 0 3-2 6-2M34 12c3 0 0-7 3-7"
}

export const ArrangementArt = <M>(h: Html.H<M>, value: Arrangement) =>
  h.svg.attrs({ viewBox: "0 0 44 26", width: "44", height: "26" }).children(
    h.path.class("art-wire").attr("d", wires[value]),
    Array.map(nodes[value], ([x, y, width, height]) =>
      h.rect
        .key(`${x} ${y}`)
        .class("art-node")
        .attrs({ x: `${x}`, y: `${y}`, width: `${width}`, height: `${height}`, rx: "1.5" })
    )
  )

const shapes: Readonly<Record<SizeName, readonly [width: number, height: number]>> = {
  fit: [28, 18],
  og: [38, 20],
  square: [22, 22],
  landscape: [39, 22],
  vertical: [13, 23]
}

export const SizeArt = <M>(h: Html.H<M>, value: SizeName) => {
  const [width, height] = shapes[value]
  return h.svg.attrs({ viewBox: "0 0 44 26", width: "44", height: "26" }).children(
    h.rect.class("art-shape", value === "fit" && "art-loose").attrs({
      x: `${(44 - width) / 2}`,
      y: `${(26 - height) / 2}`,
      width: `${width}`,
      height: `${height}`,
      rx: "2"
    })
  )
}
