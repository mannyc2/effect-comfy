/**
 * The small pictures ComfyUI's editor puts on nodes, drawn here from scratch
 * as lines on a 16 by 16 square.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import * as Scene from "@effect-diagram/scene/Scene"
import { Array } from "effect"
import type { Point } from "../WorkflowView.ts"
import type { Pen } from "./pen.ts"

type Round = readonly [x: number, y: number, radius: number]

/** A picture: SVG path data (`M`, `L`, `H`, `V`, `C` and `Z`) and circles, empty and full. */
export interface Icon {
  readonly path?: string
  readonly rings?: ReadonlyArray<Round>
  readonly dots?: ReadonlyArray<Round>
}

export const chevronDown: Icon = { path: "M4 6L8 10L12 6" }
export const chevronUp: Icon = { path: "M4 10L8 6L12 10" }
export const chevronLeft: Icon = { path: "M10 4L6 8L10 12" }
export const chevronRight: Icon = { path: "M6 4L10 8L6 12" }
export const minus: Icon = { path: "M3.3 8H12.7" }
export const plus: Icon = { path: "M3.3 8H12.7M8 3.3V12.7" }
export const cross: Icon = { path: "M4 4L12 12M12 4L4 12" }

export const undo: Icon = {
  path: "M6 9.3L2.7 6L6 2.7M2.7 6H9.7C11.7 6 13.3 7.6 13.3 9.7C13.3 11.7 11.7 13.3 9.7 13.3H7.3"
}
export const redo: Icon = {
  path: "M10 9.3L13.3 6L10 2.7M13.3 6H6.3C4.3 6 2.7 7.6 2.7 9.7C2.7 11.7 4.3 13.3 6.3 13.3H8.7"
}

/** A new number every time: two lines that cross. */
export const shuffle: Icon = {
  path:
    "M1.4 4.7H3.4C5.4 4.7 6.4 6.2 8 8C9.6 9.8 10.6 11.3 12.6 11.3H14.4M12 8.9L14.4 11.3L12 13.7" +
    "M1.4 11.3H3.4C4.6 11.3 5.5 10.8 6.3 10M9.7 6C10.5 5.2 11.4 4.7 12.6 4.7H14.4M12 2.3L14.4 4.7L12 7.1"
}

/** The same number every time: a pencil crossed out. */
export const pencilOff: Icon = {
  path:
    "M9.3 4.1L11 2.4C11.7 1.7 12.9 1.7 13.6 2.4C14.3 3.1 14.3 4.3 13.6 5L11.9 6.7" +
    "M9.5 9.1L5.2 13.4L2 14L2.6 10.8L6.9 6.5M2 2L14 14"
}

/** Around and around. */
export const repeat: Icon = {
  path:
    "M11.4 1.4L14 4L11.4 6.6M2 7.4V6.7C2 5.2 3.2 4 4.7 4H14" +
    "M4.6 14.6L2 12L4.6 9.4M14 8.6V9.3C14 10.8 12.8 12 11.3 12H2"
}

export const play: Icon = { path: "M4 2.6L13 8L4 13.4Z" }

export const volume: Icon = {
  path:
    "M7.3 3.3L4.5 6H2.4C1.9 6 1.5 6.4 1.5 6.9V9.1C1.5 9.6 1.9 10 2.4 10H4.5L7.3 12.7Z" +
    "M10.3 6C11.4 7.1 11.4 8.9 10.3 10M12.6 3.8C14.9 6.1 14.9 9.9 12.6 12.2"
}

export const download: Icon = {
  path: "M8 2V10M4.7 6.7L8 10L11.3 6.7M2 10V12.7C2 13.4 2.6 14 3.3 14H12.7C13.4 14 14 13.4 14 12.7V10"
}

export const folderSearch: Icon = {
  path:
    "M6.8 13.3H2.7C1.9 13.3 1.3 12.7 1.3 12V3.3C1.3 2.6 1.9 2 2.7 2H5.4L7.2 4.3H13.3C14.1 4.3 14.7 4.9 14.7 5.7V7.6" +
    "M12.9 12.9L14.6 14.6",
  rings: [[11.3, 11.3, 2.2]]
}

export const layers: Icon = {
  path: "M8 1.5L14.4 4.8L8 8.1L1.6 4.8ZM1.6 8L8 11.3L14.4 8M1.6 11.2L8 14.5L14.4 11.2"
}

const square =
  "M3.3 2H12.7C13.4 2 14 2.6 14 3.3V12.7C14 13.4 13.4 14 12.7 14H3.3C2.6 14 2 13.4 2 12.7V3.3C2 2.6 2.6 2 3.3 2Z"

export const grid: Icon = { path: `${square}M2 6H14M2 10H14M6 2V14M10 2V14` }

export const picture: Icon = {
  path: `${square}M14 10L11.9 7.9C11.4 7.4 10.6 7.4 10.1 7.9L4 14`,
  rings: [[6, 6, 1.3]]
}

export const film: Icon = { path: `${square}M4.7 2V14M11.3 2V14M2 5H4.7M2 8H14M2 11H4.7M11.3 5H14M11.3 11H14` }

export const lockOpen: Icon = {
  path:
    "M3.3 7.3H12.7C13.4 7.3 14 7.9 14 8.7V13.3C14 14.1 13.4 14.7 12.7 14.7H3.3C2.6 14.7 2 14.1 2 13.3V8.7" +
    "C2 7.9 2.6 7.3 3.3 7.3ZM4.7 7.3V4.7C4.7 2.9 6.2 1.3 8 1.3C9.6 1.3 10.9 2.4 11.3 4"
}

export const palette: Icon = {
  path:
    "M8 1.4C4.3 1.4 1.4 4.3 1.4 8C1.4 11.7 4.3 14.6 8 14.6C9.1 14.6 9.7 13.9 9.7 13C9.7 12.1 9.1 11.9 9.1 11" +
    "C9.1 10.2 9.7 9.6 10.6 9.6H12.2C13.7 9.6 14.6 8.6 14.6 7.3C14.6 4 11.7 1.4 8 1.4Z",
  dots: [
    [4.6, 8.3, 0.85],
    [5.5, 5.2, 0.85],
    [8.6, 4.2, 0.85],
    [11.4, 6.1, 0.85]
  ]
}

export const expand: Icon = {
  path: "M10 2H14V6M14 2L9.6 6.4M6 14H2V10M2 14L6.4 9.6M2 6V2H6M2 2L6.4 6.4M14 10V14H10M14 14L9.6 9.6"
}

export const corners: Icon = {
  path:
    "M5.3 2H3.3C2.6 2 2 2.6 2 3.3V5.3M14 5.3V3.3C14 2.6 13.4 2 12.7 2H10.7" +
    "M10.7 14H12.7C13.4 14 14 13.4 14 12.7V10.7M2 10.7V12.7C2 13.4 2.6 14 3.3 14H5.3"
}

/** A film camera from its side. */
export const camera: Icon = {
  path:
    "M2.7 3.8H9.3C10 3.8 10.6 4.4 10.6 5.1V10.9C10.6 11.6 10 12.2 9.3 12.2H2.7C2 12.2 1.4 11.6 1.4 10.9V5.1C1.4 4.4 2 3.8 2.7 3.8Z" +
    "M10.6 7.2L14.6 4.9V11.1L10.6 8.8"
}

export const microphone: Icon = {
  path:
    "M8 1.3C6.9 1.3 6 2.2 6 3.3V8C6 9.1 6.9 10 8 10C9.1 10 10 9.1 10 8V3.3C10 2.2 9.1 1.3 8 1.3Z" +
    "M12.7 6.7V8C12.7 10.6 10.6 12.7 8 12.7C5.4 12.7 3.3 10.6 3.3 8V6.7M8 12.7V14.7"
}

export const sliders: Icon = {
  path: "M13.3 4.7H6.7M9.3 11.3H2.7",
  rings: [
    [4.7, 4.7, 2],
    [11.3, 11.3, 2]
  ]
}

/** What a row is dragged by. */
export const grip: Icon = {
  dots: Array.flatMap([6, 10], (x) => Array.map([3.3, 8, 12.7], (y): Round => [x, y, 1.1]))
}

/** A circled "i", beside what there is more to say of. */
export const info: Icon = { path: "M8 7.8V11.2M8 5.3V5.4", rings: [[8, 8, 6.7]] }

/** What a muted node shows: a circle with a line through it. */
export const blocked: Icon = { path: "M3.3 3.3L12.7 12.7", rings: [[8, 8, 6.6]] }

/** What a bypassed node shows: an arrow over a dot. */
export const over: Icon = {
  path: "M14 4.7V8.7H10M14 8.7C12.7 6.9 10.6 5.4 8 5.4C5.4 5.4 3 7 2 9.7",
  dots: [[8, 11.3, 0.9]]
}

// A small leaning tile with its top left near a point.
const tile = (x: number, y: number): string =>
  `M${x + 1.9} ${y}H${x + 4.2}C${x + 5} ${y} ${x + 5.5} ${y + 0.7} ${x + 5.3} ${y + 1.4}L${x + 4.8} ${y + 3.5}` +
  `C${x + 4.6} ${y + 4.1} ${x + 4.1} ${y + 4.5} ${x + 3.5} ${y + 4.5}H${x + 1.2}` +
  `C${x + 0.4} ${y + 4.5} ${x - 0.1} ${y + 3.8} ${x + 0.1} ${y + 3.1}L${x + 0.6} ${y + 1}` +
  `C${x + 0.8} ${y + 0.4} ${x + 1.3} ${y} ${x + 1.9} ${y}Z`

/** What a subgraph shows: three linked nodes. */
export const nodes: Icon = {
  path: `${tile(1.1, 1.2)}${tile(9.4, 1.2)}${tile(9.4, 11)}M6.6 3.2H9.4M2.9 5.7C2.2 9.6 4 12.9 7.8 12.9H9.4`
}

/** Going into a subgraph: an arrow out of a small square into a large one. */
export const enter: Icon = {
  path:
    "M0.6 7.6V2.2C0.6 1.2 1.2 0.6 2.2 0.6H13.8C14.8 0.6 15.4 1.2 15.4 2.2V13.8C15.4 14.8 14.8 15.4 13.8 15.4H8.4" +
    "M1.6 10.4H4.6C5.2 10.4 5.6 10.8 5.6 11.4V14.4C5.6 15 5.2 15.4 4.6 15.4H1.6C1 15.4 0.6 15 0.6 14.4V11.4C0.6 10.8 1 10.4 1.6 10.4Z" +
    "M7 9L12 4M8.4 4H12V7.6"
}

/** What a pinned node shows: a pushpin, in two colors. */
const pin: Icon = {
  path:
    "M6.6 0.8L12.6 2.2C13.7 2.5 13.4 5 12.2 5H11.2C10.8 5 10.6 5.3 10.5 5.7L10.3 8C10.3 8.4 10.4 8.7 10.7 9" +
    "L11.6 9.9C12.4 10.7 12 12.6 10.9 12.3L3.6 10.6C2.4 10.3 2.5 8.4 3.6 8.1L5 7.7C5.8 7.4 6.2 7 6.4 6.2" +
    "L6.8 4.4C6.9 3.9 6.8 3.6 6.4 3.3L5.9 2.9C5 2.2 5.5 0.5 6.6 0.8Z"
}
const needle: Icon = { path: "M7 11.6L6.4 14.2" }

/** Draws a pushpin with its top left at a point, which has the same colors in every theme. */
export const drawPin = (pen: Pen, at: Point): void => {
  draw(pen, needle, at, { color: "#8a8a8a", weight: 1.4 })
  draw(pen, pin, at, { color: "#fd9903", filled: true })
}

/**
 * Draws an icon with its top left at a point. Its lines are `weight` wide on its
 * 16 by 16 square, or it is `filled`, and `flipped` swaps left and right.
 */
export const draw = (
  pen: Pen,
  { dots = [], path, rings = [] }: Icon,
  { x, y }: Point,
  {
    color,
    filled = false,
    flipped = false,
    opacity = 1,
    size = 16,
    weight = 1.33
  }: {
    readonly color: string
    readonly filled?: boolean
    readonly flipped?: boolean
    readonly opacity?: number
    readonly size?: number
    readonly weight?: number
  }
): void => {
  const scale = size / 16
  const across = (value: number) => x + (flipped ? 16 - value : value) * scale
  const down = (value: number) => y + value * scale
  const line = { fill: "none", stroke: color, strokeWidth: weight * scale, cap: "round", opacity } as const
  if (path !== undefined) {
    const outline = Scene.cubicOutline(
      Array.map(Geometry.parsePath(path), ({ closed, points }) => ({
        points: Array.map(points, (value, index) => (index % 2 === 0 ? across(value) : down(value))),
        closed
      }))
    )
    pen.outline(outline, filled ? { fill: color, opacity } : line)
  }
  for (const [dx, dy, radius] of rings) {
    pen.circle({ x: across(dx), y: down(dy) }, radius * scale, line)
  }
  for (const [dx, dy, radius] of dots) {
    pen.circle({ x: across(dx), y: down(dy) }, radius * scale, { fill: color, opacity })
  }
}
