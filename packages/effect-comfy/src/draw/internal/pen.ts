/**
 * What both looks draw with: a pen that puts down effect-diagram marks in the
 * order they are painted, and text cut and wrapped the way the editor does it.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import * as Scene from "@effect-diagram/scene/Scene"
import type * as Text from "@effect-diagram/text/Text"
import { Array, Predicate, Record, String } from "effect"
import * as Fonts from "../Fonts.ts"
import type { Box, Picture, Point } from "../WorkflowView.ts"
import * as Typeset from "./typeset.ts"

/** How a string is set. */
export interface Type {
  readonly size: number
  readonly color: string
  readonly weight?: number | undefined
  readonly family?: string | undefined
  readonly italic?: boolean | undefined
}

/** How far the baseline of text `size` tall is under the middle of its line. */
export const drop = (size: number): number => size * 0.364

/** The corners of a box: top left, top right, bottom right, bottom left. */
export type Corners = readonly [number, number, number, number]

/** Where the point (0, 0) goes, and how much larger everything is there. */
export interface Placement extends Point {
  readonly scale: number
}

/** What a pen has drawn, with the paints that it made for that. */
export interface Drawing {
  readonly marks: ReadonlyArray<Scene.Mark>
  readonly groups: ReadonlyArray<Scene.Group>
  readonly fills: Readonly<Record<string, Scene.FillDef>>
  readonly effects: Readonly<Record<string, Scene.EffectDef>>
}

export interface Pen {
  /** A box with a radius for all its corners, or one for each. */
  readonly box: (box: Box, radius: number | Corners, paint: Scene.Paint) => void
  readonly circle: (at: Point, radius: number, paint: Scene.Paint) => void
  readonly outline: (outline: Scene.Outline, paint: Scene.Paint) => void
  readonly polygon: (points: ReadonlyArray<Point>, paint: Scene.Paint) => void
  readonly line: (points: ReadonlyArray<Point>, paint: Scene.Paint) => void
  /** Part of a circle, clockwise from one angle to another, as a line. */
  readonly arc: (at: Point, radius: number, from: number, to: number, paint: Scene.Paint) => void
  /** One line, `at` on its baseline. */
  readonly text: (at: Point, text: string, type: Type, anchor?: "start" | "middle" | "end") => void
  /** Lines `height` apart, `at` on the first one's baseline. */
  readonly lines: (at: Point, lines: ReadonlyArray<string>, type: Type, height: number) => void
  readonly picture: (box: Box, picture: Picture) => void
  /**
   * Draws each thing inside fainter by itself, so that it shows what is under
   * it, as the editor's canvas does. Pictures stay as they are: the editor draws
   * them later. A group with an `opacity` fades as one.
   */
  readonly faded: (opacity: number, draw: () => void) => void
  /** Draws a part of the workflow: its marks are named for it. */
  readonly part: (part: string, role: Scene.Role, label: string, draw: () => void) => void
  /**
   * Draws what is inside moved and scaled, cut to a box or faded together. The
   * box is in the coordinates of what is inside. Nothing is left of a group
   * that nothing is drawn in.
   */
  readonly group: (
    options: {
      readonly to?: Placement | undefined
      readonly clip?: Box | undefined
      readonly radius?: number | undefined
      readonly opacity?: number | undefined
      readonly effect?: string | undefined
    },
    draw: () => void
  ) => void
  /** A paint, by its name. */
  readonly paint: (fill: Scene.FillDef) => string
  /** An effect, by the name it is given or one of its own. */
  readonly effect: (effect: Scene.EffectDef, name?: string) => string
  /** A paint that goes through these colors from left to right, by its name. */
  readonly gradient: (stops: ReadonlyArray<Scene.Stop>) => string
  /** How wide a line is, whatever its color. */
  readonly width: (text: string, type: Omit<Type, "color">) => number
  readonly drawing: () => Drawing
}

const fontOf = (type: Omit<Type, "color">, line?: { readonly lineHeight: number }): Text.Font => ({
  family: type.family ?? Fonts.sans,
  size: type.size,
  weight: type.weight ?? 400,
  ...(type.italic === true ? { style: "italic" as const } : {}),
  ...line
})

// SVG shows a run of spaces as one, and none at either end of a line.
const nonBreaking = "\u{a0}"
const keepSpaces = (line: string): string => String.replace(line, /^ | (?= )|(?<= ) | $/g, nonBreaking)

// A line of text, cut where its typeface changes.
type Line = ReadonlyArray<Typeset.Stretch & { readonly width: number }>

const widthOf = (line: Line): number => Array.reduce(line, 0, (sum, { width }) => sum + width)

/** A box with a radius for each corner. */
export const roundedBox = ({ height, width, x, y }: Box, corners: Corners): Scene.Outline => {
  const most = Math.min(width, height) / 2
  const [a, b, c, d] = [
    Math.min(corners[0], most),
    Math.min(corners[1], most),
    Math.min(corners[2], most),
    Math.min(corners[3], most)
  ]
  const right = x + width
  const bottom = y + height
  const points: Array<number> = [x + a, y]
  const turn = (one: Point, two: Point, at: Point) => {
    points.push(one.x, one.y, two.x, two.y, at.x, at.y)
  }
  const k = 1 - Geometry.KAPPA
  Geometry.lineTo(points, right - b, y)
  turn({ x: right - b * k, y }, { x: right, y: y + b * k }, { x: right, y: y + b })
  Geometry.lineTo(points, right, bottom - c)
  turn({ x: right, y: bottom - c * k }, { x: right - c * k, y: bottom }, { x: right - c, y: bottom })
  Geometry.lineTo(points, x + d, bottom)
  turn({ x: x + d * k, y: bottom }, { x, y: bottom - d * k }, { x, y: bottom - d })
  Geometry.lineTo(points, x, y + a)
  turn({ x, y: y + a * k }, { x: x + a * k, y }, { x: x + a, y })
  return Scene.cubicOutline([{ points, closed: true }], "nonzero")
}

// Part of a circle as cubic Bezier curves, none longer than a quarter of it.
const arcOf = (at: Point, radius: number, from: number, to: number): Scene.Outline => {
  const count = Math.max(1, Math.ceil((to - from) / (Math.PI / 2)))
  const step = (to - from) / count
  const reach = (4 / 3) * Math.tan(step / 4) * radius
  const on = (angle: number): Point => ({ x: at.x + Math.cos(angle) * radius, y: at.y + Math.sin(angle) * radius })
  const start = on(from)
  const points = Array.flatMap(Array.range(0, count - 1), (index) => {
    const [one, two] = [from + index * step, from + (index + 1) * step]
    const [a, b] = [on(one), on(two)]
    return [
      a.x - Math.sin(one) * reach,
      a.y + Math.cos(one) * reach,
      b.x + Math.sin(two) * reach,
      b.y - Math.cos(two) * reach,
      b.x,
      b.y
    ]
  })
  return Scene.cubicOutline([{ points: [start.x, start.y, ...points], closed: false }])
}

export const make = (measure: Text.Measure): Pen => {
  const marks: Array<Scene.Mark> = []
  const groups: Array<Scene.Group> = []
  const fills: Array<readonly [name: string, fill: Scene.FillDef]> = []
  const effects: Array<readonly [name: string, effect: Scene.EffectDef]> = []
  let part = { part: "canvas", role: "decoration" as Scene.Role, label: "" }
  let group: string | undefined
  let named = false
  let strength = 1
  const base = (own?: Scene.Paint) => {
    const label = part.label === "" || named ? {} : { label: part.label }
    named = true
    const paint = own === undefined || strength === 1 ? own : { ...own, opacity: (own.opacity ?? 1) * strength }
    return {
      id: `m${marks.length}`,
      role: part.role,
      part: part.part,
      ...label,
      ...(paint === undefined ? {} : { paint }),
      ...(group === undefined ? {} : { group })
    }
  }
  const set = (text: string, type: Omit<Type, "color">): Line =>
    Array.map(Typeset.stretches(text, type.family ?? Fonts.sans), (stretch) => {
      const { family } = stretch
      const kept = keepSpaces(stretch.text)
      return { family, text: kept, width: measure({ text: kept, font: fontOf({ ...type, family }) }).width }
    })
  const put = (at: Point, stretches: Line, type: Type, anchor: "start" | "middle" | "end" = "start") => {
    const whole = widthOf(stretches)
    // One stretch keeps its anchor, so it holds its place in any typeface.
    const alone = stretches.length === 1
    let x = alone || anchor === "start" ? at.x : anchor === "end" ? at.x - whole : at.x - whole / 2
    for (const stretch of stretches) {
      if (String.trim(stretch.text) !== "") {
        marks.push({
          _tag: "Text",
          ...base({ fill: type.color }),
          x,
          y: at.y,
          lines: [stretch.text],
          widths: [stretch.width],
          font: fontOf({ ...type, family: stretch.family }),
          anchor: alone ? anchor : "start"
        })
      }
      x += stretch.width
    }
  }
  const draw = {
    paint: (fill: Scene.FillDef): string => {
      const name = `paint-${fills.length}`
      fills.push([name, fill])
      return name
    },
    box: (box: Box, radius: number | Corners, paint: Scene.Paint) => {
      const { height, width, x, y } = box
      marks.push(
        Predicate.isNumber(radius)
          ? { _tag: "Rect", ...base(paint), x, y, width, height, radius }
          : { _tag: "Path", ...base(paint), outline: roundedBox(box, radius) }
      )
    },
    circle: (at: Point, radius: number, paint: Scene.Paint) => {
      marks.push({ _tag: "Ellipse", ...base(paint), cx: at.x, cy: at.y, rx: radius, ry: radius })
    },
    outline: (outline: Scene.Outline, paint: Scene.Paint) => {
      marks.push({ _tag: "Path", ...base(paint), outline })
    },
    lines: (at: Point, lines: ReadonlyArray<string>, type: Type, height: number) => {
      const family = type.family ?? Fonts.sans
      const settings = Array.map(lines, (line) => set(line, type))
      if (Array.some(settings, (stretches) => Array.some(stretches, (stretch) => stretch.family !== family))) {
        for (const [index, stretches] of settings.entries()) {
          put({ x: at.x, y: at.y + index * height }, stretches, type)
        }
        return
      }
      if (Array.some(lines, (line) => String.trim(line) !== "")) {
        marks.push({
          _tag: "Text",
          ...base({ fill: type.color }),
          x: at.x,
          y: at.y,
          lines: Array.map(settings, (stretches) =>
            Array.join(
              Array.map(stretches, (stretch) => stretch.text),
              ""
            )
          ),
          widths: Array.map(settings, (stretches) => widthOf(stretches)),
          font: fontOf(type, { lineHeight: height / type.size }),
          anchor: "start"
        })
      }
    },
    text: (at: Point, text: string, type: Type, anchor?: "start" | "middle" | "end") =>
      put(at, set(text, type), type, anchor),
    picture: (box: Box, { data, height, mime, width: wide }: Picture) => {
      marks.push({
        _tag: "Image",
        ...base(),
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        href: `data:${mime};base64,${data}`,
        fit: "contain",
        radius: 0,
        natural: { width: wide, height }
      })
    }
  }
  return {
    ...draw,
    width: (text, type) => widthOf(set(text, type)),
    polygon: (points, paint) => draw.outline(Scene.polyline(points, { closed: true }), paint),
    line: (points, paint) => draw.outline(Scene.polyline(points), paint),
    arc: (at, radius, from, to, paint) => draw.outline(arcOf(at, radius, from, to), { fill: "none", ...paint }),
    faded: (opacity, inside) => {
      const outer = strength
      strength = outer * opacity
      inside()
      strength = outer
    },
    part: (name, role, label, inside) => {
      const [outer, outerNamed] = [part, named]
      part = { part: name, role, label }
      named = false
      inside()
      part = outer
      named = outerNamed
    },
    group: ({ clip, effect, opacity, radius, to }, inside) => {
      const outer = group
      const [drawn, grouped] = [marks.length, groups.length]
      const id = `g${grouped}`
      groups.push({
        id,
        ...(outer === undefined ? {} : { parent: outer }),
        ...(to === undefined ? {} : { transform: [to.scale, 0, 0, to.scale, to.x, to.y] }),
        ...(clip === undefined ? {} : { clip: { _tag: "Rect", ...clip, ...(radius === undefined ? {} : { radius }) } }),
        ...(opacity === undefined || opacity === 1 ? {} : { opacity }),
        ...(effect === undefined ? {} : { effect })
      })
      group = id
      inside()
      group = outer
      if (marks.length === drawn) {
        groups.length = grouped
      }
    },
    paint: draw.paint,
    gradient: (stops) => draw.paint({ _tag: "LinearGradient", angle: 0, stops }),
    effect: (effect, name = `effect-${effects.length}`) => {
      effects.push([name, effect])
      return name
    },
    drawing: () => ({ marks, groups, fills: Record.fromEntries(fills), effects: Record.fromEntries(effects) })
  }
}

/** The most characters of `text` that are no wider than `most`, with room for `tail`. */
export const fitting = (text: string, most: number, width: (text: string) => number, tail = 0): string => {
  const fits = (part: string) => width(part) + tail <= most
  // Twice as much each time, so that nothing far past the edge is measured.
  let size = 32
  while (fits(String.slice(text, 0, size))) {
    if (size >= text.length) {
      return text
    }
    size *= 2
  }
  const characters = Array.fromIterable(String.slice(text, 0, size))
  let low = 0
  let high = characters.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(Array.join(Array.take(characters, middle), ""))) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  return Array.join(Array.take(characters, low), "")
}

/** `text` cut to `most` wide with `end` after it, or whole when it fits, or nothing when not even `end` does. */
export const ellipsized = (text: string, most: number, width: (text: string) => number, end = "\u{2026}"): string =>
  width(text) <= most ? text : width(end) > most ? "" : `${fitting(text, most, width, width(end))}${end}`

// What no line ends after, and what none starts with, unless at a space.
const opening = "(\\[{<\"'\\u{ab}\\u{2018}\\u{201c}\\u{3008}\\u{300a}\\u{300c}\\u{300e}\\u{3010}\\u{ff08}"
const closing =
  "!\"'),./:;?\\]}\\u{ab}\\u{bb}\\u{2013}\\u{2018}\\u{2019}\\u{201c}\\u{201d}\\u{2026}\\u{3001}\\u{3002}\\u{3005}" +
  "\\u{3009}\\u{300b}\\u{300d}\\u{300f}\\u{3011}\\u{30fb}\\u{ff01}\\u{ff09}\\u{ff0c}\\u{ff0e}\\u{ff1a}\\u{ff1b}\\u{ff1f}"

// Where a line can end, as measured in Chrome for each two characters.
const lineEnd = new RegExp(
  Array.join(
    [
      "(?<= )(?=[^ ])",
      // On either side of a wide character.
      `(?<=(?![${opening}])[${Typeset.wideRange}])(?=[^ ${closing}-])`,
      `(?<=[^ ${opening}])(?=(?![${closing}])[${Typeset.wideRange}])`,
      // After a hyphen, but not one that is the sign of a number.
      `(?<=-)(?=[^ ${closing}\\p{N}])`,
      "(?<=[\\p{L}\\p{N}]-)(?=\\p{N})",
      // After a dash, an ellipsis or a question mark, and before an em dash.
      `(?<=[?\\u{2013}\\u{2014}\\u{2026}])(?=[^ ${closing}\\u{2014}-])`,
      `(?<=[^ ${opening}\\u{2014}])(?=\\u{2014})`,
      // Before a bracket that opens after a mark, but not one that follows a word, as in `f(x)`.
      '(?<=[!"#%&)*+,.:;=>\\\\\\]|}~-])(?=[(<\\[{])'
    ],
    "|"
  ),
  "u"
)

/** The pieces of `text` that a line can end after, each with the spaces that follow it. */
export const words = (text: string): ReadonlyArray<string> =>
  Array.filter(String.split(text, lineEnd), (piece) => piece !== "")

/**
 * The lines a browser breaks `text` into in a box `most` wide that keeps its
 * spaces and line breaks (`white-space: pre-wrap`): as many words on each as
 * fit, a word wider than the box broken where it must. At most `count` lines.
 */
export const wrapped = (
  text: string,
  most: number,
  width: (text: string) => number,
  count: number
): ReadonlyArray<string> => {
  const lines: Array<string> = []
  for (const paragraph of String.split(text, /\r\n|\n|\r/)) {
    let line = ""
    // The spaces after a word can hang over the edge.
    for (const each of words(paragraph)) {
      if (line !== "" && width(line + String.trimEnd(each)) > most) {
        lines.push(line)
        line = ""
      }
      let rest = each
      let head = fitting(rest, most, width)
      while (head.length < String.trimEnd(rest).length && lines.length < count) {
        const [first = rest] = rest
        const taken = head === "" ? first : head
        lines.push(taken)
        rest = String.slice(rest, taken.length)
        head = fitting(rest, most, width)
      }
      line += rest
      if (lines.length >= count) {
        return Array.take(lines, count)
      }
    }
    lines.push(line)
    if (lines.length >= count) {
      return Array.take(lines, count)
    }
  }
  return lines
}
