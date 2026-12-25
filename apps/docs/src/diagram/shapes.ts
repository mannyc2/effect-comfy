/**
 * What drawings that are put together by hand are made of. Each is a small
 * stage in two parts: yours is of the page's paper, and ComfyUI's is its dark
 * canvas.
 */
import { Array, Record, Predicate } from "effect"
import { Scene } from "effect-diagram"
import { danger, inks } from "./paper.ts"
import { wireOnPaper } from "./wires.ts"

export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
export type Mark = Scene.Mark
export type Marks = ReadonlyArray<Mark>

const always = (color: string): Scene.Swatch => ({ light: color, dark: color })

/** ComfyUI's own colors, for what is on its canvas. */
const wires = {
  MODEL: "#b39ddb",
  CLIP: "#ffd500",
  VAE: "#ff6e6e",
  CONDITIONING: "#ffa931",
  LATENT: "#ff9cf9",
  IMAGE: "#64b5f6",
  MASK: "#81c784"
} as const
export type Type = keyof typeof wires

const palette = {
  ...inks,
  ours: { light: "#fafbfc", dark: "#35363b" },
  line: { light: "#c9cbd3", dark: "#5a5c65" },
  words: { light: "#1b1b1f", dark: "#eeeff2" },
  quiet: { light: "#5b5d66", dark: "#b6b8c0" },
  faint: { light: "#dcdee4", dark: "#4d4f58" },
  lit: { light: "#e6e7ec", dark: "#45474f" },
  /** That of a figure in the page. */
  ground: { light: "#e2e3e6", dark: "#34353a" },
  wrong: danger,
  "wrong-ground": { light: "#f9e2df", dark: "#57393a" },
  night: always("#1b1b1e"),
  dots: always("#393a40"),
  node: always("#303136"),
  head: always("#5a5c66"),
  field: always("#222327"),
  bright: always("#ececef"),
  dim: always("#a6a8b1"),
  alarm: always("#ff7d73"),
  /** What has no type, on paper as on the canvas. */
  plain: always("#8b8d97"),
  ...Record.mapEntries(wires, (color, type) => [`${type}/night`, always(color)] as const),
  ...Record.mapEntries(wires, (_, type) => [`${type}/paper`, wireOnPaper(type)] as const)
}
export type Ink = keyof typeof palette | "none" | "out"

export interface Look {
  readonly fill?: Ink
  readonly stroke?: Ink
  readonly wide?: number
  readonly dash?: ReadonlyArray<number>
  readonly opacity?: number
}
const paintOf = ({ dash, fill = "none", opacity = 1, stroke, wide = 1.5 }: Look): Scene.Paint => ({
  fill,
  opacity,
  ...(stroke !== undefined && { stroke, strokeWidth: wide }),
  ...(dash !== undefined && { dash })
})

const named = (id: string) => ({ id, part: id, role: "group" as const })

export const Rect = (id: string, box: Box, look: Look & { readonly radius?: number }): Mark => ({
  _tag: "Rect",
  ...named(id),
  ...box,
  radius: Math.min(look.radius ?? 5, box.width / 2, box.height / 2),
  paint: paintOf(look)
})

export const Dot = (id: string, { x, y }: Scene.Point, radius: number, look: Look): Mark => ({
  _tag: "Ellipse",
  ...named(id),
  cx: x,
  cy: y,
  rx: radius,
  ry: radius,
  paint: paintOf(look)
})

export const Words = (
  id: string,
  { x, y }: Scene.Point,
  text: string,
  options: {
    readonly fill?: Ink
    readonly size?: number
    readonly weight?: number
    readonly anchor?: "start" | "middle" | "end"
    readonly opacity?: number
    /** As code is written. */
    readonly isCode?: boolean
  } = {}
): Mark => {
  const { anchor = "start", fill = "words", isCode = false, opacity = 1, size = 11.5, weight = 500 } = options
  return {
    _tag: "Text",
    ...named(id),
    role: "label",
    x,
    y,
    lines: [text],
    // Given a width, a browser would stretch the text to it.
    widths: [0],
    font: { family: "Recursive", size, weight },
    anchor,
    paint: paintOf({ fill, opacity }),
    ...(isCode && { class: "idea-code" })
  }
}

export const Picture = (id: string, box: Box, name: string, options: { opacity?: number; radius?: number } = {}) => {
  const { opacity = 1, radius = 5 } = options
  return {
    _tag: "Image",
    ...named(id),
    ...box,
    href: `/pictures/${name}`,
    radius: Math.min(radius, box.width / 2, box.height / 2),
    paint: { opacity }
  } satisfies Mark
}

export const Lines = (id: string, lines: ReadonlyArray<ReadonlyArray<Scene.Point>>, look: Look): Mark => ({
  _tag: "Path",
  ...named(id),
  role: "decoration",
  outline: Scene.cubicOutline(
    Array.map(lines, (points) => ({
      closed: false,
      points: Array.flatMap(points, ({ x, y }, index) => (index === 0 ? [x, y] : [x, y, x, y, x, y]))
    }))
  ),
  paint: { ...paintOf(look), cap: "round" }
})

export const Tick = (id: string, { x, y }: Scene.Point, look: Look = {}): Mark =>
  Lines(
    id,
    [
      [
        { x: x - 4, y },
        { x: x - 1, y: y + 3.5 },
        { x: x + 5, y: y - 4 }
      ]
    ],
    { stroke: "words", wide: 1.75, ...look }
  )

export const Cross = (id: string, { x, y }: Scene.Point, look: Look = {}): Mark =>
  Lines(
    id,
    [
      [
        { x: x - 4, y: y - 4 },
        { x: x + 4, y: y + 4 }
      ],
      [
        { x: x + 4, y: y - 4 },
        { x: x - 4, y: y + 4 }
      ]
    ],
    { stroke: "wrong", wide: 1.75, ...look }
  )

/** Where a picture is going to be. */
export const Place = (id: string, box: Box, look: Look = {}): Mark =>
  Rect(id, box, { stroke: "head", wide: 1.25, dash: [3, 3], radius: 5, ...look })

/** A node of a workflow: its box, its name, what it is set to, and its sockets. */
export const Node = (
  id: string,
  box: Box,
  options: {
    readonly title?: string
    readonly takes?: ReadonlyArray<Type>
    readonly gives?: Type
    /** How many values it has. */
    readonly fields?: number
    /** How much of its work is done, from 0 to 1. */
    readonly done?: number
    /** The color of the edge, for one that is meant. */
    readonly edge?: Ink
    readonly opacity?: number
  } = {}
): Marks => {
  const { done = 0, edge = "head", fields = 0, gives, opacity = 1, takes = [], title } = options
  const low = title === undefined ? 12 : 13
  return [
    Rect(id, box, { fill: "node", stroke: edge, wide: edge === "head" ? 0.75 : 1.75, radius: 6, opacity }),
    Rect(
      `${id}/done`,
      { ...box, width: Math.max(12, box.width * done) },
      { fill: `${gives ?? "IMAGE"}/night`, radius: 6, opacity: done === 0 ? 0 : 0.26 * opacity }
    ),
    title === undefined
      ? Rect(
          `${id}/title`,
          { x: box.x + 9, y: box.y + low - 2, width: box.width * 0.42, height: 4 },
          { fill: "dim", radius: 2, opacity: 0.7 * opacity }
        )
      : Words(`${id}/title`, { x: box.x + 9, y: box.y + low + 3.5 }, title, { fill: "bright", size: 10.5, opacity }),
    // `makeBy` makes one at least.
    ...(fields === 0
      ? []
      : Array.makeBy(fields, (index) =>
          Rect(
            `${id}/field ${index}`,
            { x: box.x + 9, y: box.y + low + 11 + index * 11, width: box.width - 18, height: 7 },
            { fill: "field", radius: 3.5, opacity }
          )
        )),
    ...Array.map(takes, (type, index) =>
      Dot(`${id}/in ${type}`, { x: box.x, y: box.y + low + index * 13 }, 3, { fill: `${type}/night`, opacity })
    ),
    ...(gives === undefined
      ? []
      : [Dot(`${id}/out`, { x: box.x + box.width, y: box.y + low }, 3, { fill: `${gives}/night`, opacity })])
  ]
}

/** A line of a program: words, and bars where what it says doesn't matter. */
export const Code = (
  id: string,
  at: Scene.Point,
  parts: ReadonlyArray<string | readonly [length: number, ink?: Ink]>,
  options: { readonly opacity?: number; readonly size?: number } = {}
): Marks => {
  const { opacity = 1, size = 10.5 } = options
  return Array.mapAccum(parts, at.x, (x, part, index) => {
    if (Predicate.isString(part)) {
      return [
        x + part.length * size * 0.6 + 5,
        Words(`${id}/${index}`, { x, y: at.y + size * 0.35 }, part, { isCode: true, size, opacity })
      ]
    }
    const [length, ink = "faint"] = part
    return [
      x + length + 5,
      Rect(`${id}/${index}`, { x, y: at.y - 2.5, width: length, height: 5 }, { fill: ink, radius: 2.5, opacity })
    ]
  })[1]
}

/** A card of yours. */
export const Card = (id: string, box: Box, look: Look & { readonly radius?: number } = {}): Mark =>
  Rect(id, box, { fill: "ours", stroke: "line", wide: 1.25, radius: 7, ...look })

const lines = [[14, 26], [38], [20, 14], [30], [12, 24], [34]] as const

/** A program of yours: a card, and in it as many lines as there is room for. */
export const Program = (id: string, box: Box, look: Look = {}): Marks => {
  const count = Math.floor((box.height - 18) / 13)
  const top = box.y + (box.height - (count - 1) * 13) / 2
  return [
    Card(id, box, look),
    ...Array.flatMap(Array.take(lines, count), (lengths, row) =>
      Code(
        `${id} line ${row}`,
        { x: box.x + 10, y: top + row * 13 },
        Array.map(lengths, (length) => [(length * (box.width - 20)) / 50] as const)
      )
    )
  ]
}

/** A piece of ComfyUI's canvas, with its dots. */
export const Canvas = (id: string, box: Box, options: { radius?: number; opacity?: number } = {}): Marks => {
  const { opacity = 1, radius = 0 } = options
  const gap = 14
  const [across, down] = [Math.floor(box.width / gap), Math.floor(box.height / gap)]
  const start = { x: box.x + (box.width - (across - 1) * gap) / 2, y: box.y + (box.height - (down - 1) * gap) / 2 }
  return [
    Rect(id, box, { fill: "night", radius, opacity }),
    Lines(
      `${id}/dots`,
      Array.flatMap(
        Array.makeBy(across, (column) => start.x + column * gap),
        (x) =>
          Array.makeBy(down, (row) => {
            const y = start.y + row * gap
            return [
              { x, y },
              { x: x + 0.01, y }
            ]
          })
      ),
      { stroke: "dots", wide: 1.4, opacity }
    )
  ]
}

const letters: ReadonlyArray<readonly [letters: string, width: number]> = [
  [" |", 0.3],
  ["!',.:;ijl`’", 0.35],
  ["()f", 0.4],
  ["-r[]", 0.45],
  ["IJct", 0.5],
  ["EFLsz{}", 0.55],
  ["ADGHNOQUVY", 0.65],
  ["Mw", 0.8],
  ["m", 0.85],
  ["W", 0.95]
]
const widths = new Map(
  Array.flatMap(letters, ([all, width]) => Array.map(Array.fromIterable(all), (letter) => [letter, width] as const))
)

/** How wide words are, in any weight of the site's type. A server has nothing to measure them with. */
export const widthOf = (text: string, size: number): number =>
  Array.reduce(Array.fromIterable(text), 0, (sum, letter) => sum + (widths.get(letter) ?? 0.6)) * size

export interface Size {
  readonly width: number
  readonly height: number
}

/** Marks on whatever is under them. A fill that is `out` says that there is no way through. */
export const bare = ({ height, width }: Size, title: string, marks: Marks): Scene.Scene =>
  Scene.modify(Scene.empty(width, height), () => ({
    type: "idea",
    title,
    palette,
    defs: {
      fills: { out: { _tag: "Pattern", kind: "hatch", size: 7, color: "wrong", strokeWidth: 2, opacity: 0.45 } }
    },
    marks
  }))

/** The stage: your part of it, and what stands on it. */
export const stage = (size: Size, title: string, marks: Marks): Scene.Scene =>
  bare(size, title, [Rect("ours", { x: 0, y: 0, ...size }, { fill: "ours", radius: 0 }), ...marks])
