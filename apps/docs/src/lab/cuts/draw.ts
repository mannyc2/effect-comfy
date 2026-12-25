/**
 * The runs under each other, in ComfyUI's time, each cut off a little later
 * than the one above it. Beside them is the picture, a line from each run: a
 * run that gave none leaves a gap in it.
 */
import { Array, Option, Schema, Predicate, Record } from "effect"
import { Scene, Transition } from "effect-diagram"
import type { Between } from "../../diagram/Moving.ts"
import { inks } from "../../diagram/paper.ts"
import { wireOnPaper } from "../../diagram/wires.ts"
import { every, moments, steps, whole, type Work, works } from "./plan.ts"
import type { Tried } from "./Tried.ts"

export const forms = {
  wide: {
    width: 608,
    height: 406,
    time: { x: 0, width: 300 },
    picture: { x: 308, width: 300, href: "/pictures/storm.webp" },
    rows: { y: 22, each: 6 },
    text: 13,
    says: "a line of the picture from each run"
  },
  narrow: {
    width: 350,
    height: 286,
    time: { x: 0, width: 166 },
    picture: { x: 174, width: 176, href: "/pictures/shapes/storm-tall.webp" },
    rows: { y: 22, each: 4 },
    text: 12,
    says: "a line from each run"
  }
} as const
export type FormName = keyof typeof forms
type Form = (typeof forms)[FormName]

/** What of the drawing something is about. The rest steps back. */
export const Part = Schema.Literals(["loads", "reads", "steps", "saves", "cut", "picture"])
export type Part = typeof Part.Type

export interface Shown {
  readonly tries: ReadonlyArray<Tried>
  /** The run that someone points at. */
  readonly row: number | undefined
  /** What is meant right now, if not all of it. */
  readonly lit: ReadonlyArray<Part>
}

/** As much time as there is room for. */
const room = 12_000
/** It takes a moment to connect again. This is longer than that, for it to be seen. */
const gap = 6

const back = 0.16

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
const contourOf = ({ height, width, x, y }: Box): Scene.Contour => {
  const [right, low] = [x + width, y + height]
  return {
    closed: true,
    points: [x, y, x, y, right, y, right, y, right, y, right, low, right, low, right, low, x, low, x, low]
  }
}
const Boxes = (id: string, boxes: ReadonlyArray<Box>, paint: Scene.Paint): Scene.Mark => ({
  _tag: "Path",
  id,
  part: id,
  role: "group",
  outline: Scene.cubicOutline(Array.map(boxes, (box) => contourOf(box))),
  paint
})
const Words = (
  id: string,
  { x, y }: Scene.Point,
  text: string,
  size: number,
  options: {
    readonly anchor?: "start" | "middle" | "end"
    readonly turn?: number
    readonly opacity?: number
    readonly fill?: string
  } = {}
): Scene.Mark => {
  const { anchor = "start", fill = "text2", opacity = 1, turn } = options
  const [cos, sin] = turn === undefined ? [1, 0] : [Math.cos(turn), Math.sin(turn)]
  return {
    _tag: "Text",
    id,
    part: id,
    role: "label",
    x: 0,
    y: 0,
    lines: [text],
    // Given a width, a browser would stretch the text to it.
    widths: [0],
    font: { family: "Recursive", size, weight: 450 },
    anchor,
    transform: [cos, sin, -sin, cos, x, y],
    paint: { fill, opacity }
  }
}

const cellsOf = ({ rows, time }: Form, { from, to }: Work, tries: ReadonlyArray<Tried>) => {
  const along = (at: number): number => time.x + (at / room) * time.width
  const [start, end] = [along(from), along(to)]
  return Array.map(moments, (_, row) => {
    const box = (left: number, right: number): Box => ({
      x: left,
      y: rows.y + row * rows.each,
      width: Math.max(0, right - left),
      height: rows.each - 1
    })
    return Option.match(Array.get(tries, row), {
      onNone: () => ({ before: box(start, start), after: box(start, start), unheard: box(start, start) }),
      onSome: ({ cut, isDone }) => {
        const off = along(cut)
        const on = Math.min(end, Math.max(start, off + gap))
        return {
          before: box(start, Math.max(start, Math.min(end, off))),
          after: box(on, isDone ? end : on),
          unheard: box(isDone ? end : on, end)
        }
      }
    })
  })
}

export const sceneOf = (name: FormName, { lit, row, tries }: Shown): Scene.Scene => {
  const form = forms[name]
  const { height, picture, rows, says, text, time, width } = form
  const along = (at: number): number => time.x + (at / room) * time.width
  const tall = rows.each * moments.length
  const bottom = rows.y + tall
  const shows = (part: Part): number => (lit.length === 0 || Array.contains(lit, part) ? 1 : back)
  const done = rows.each * tries.length
  const slope = Math.atan2(rows.each, (every / room) * time.width)
  // Under the line that the cuts make, where every program has heard what happened.
  const under = { at: 7000, away: 6 + text * 0.75 }

  const bands = Array.flatMap(works, (work) => {
    const cells = cellsOf(form, work, tries)
    const opacity = shows(work.part)
    return [
      Boxes(
        `heard/${work.part}`,
        Array.flatMap(cells, ({ after, before }) => [before, after]),
        { fill: `${work.type}/full`, opacity }
      ),
      Boxes(
        `unheard/${work.part}`,
        Array.map(cells, ({ unheard }) => unheard),
        { fill: `${work.type}/trace`, opacity }
      )
    ]
  })
  const cuts = Array.map(tries, ({ cut }, index) => ({
    x: along(cut),
    y: rows.y + index * rows.each,
    width: 2,
    height: rows.each - 1
  }))
  const missing = Array.map(moments, (_, index) => {
    const isGiven = Option.exists(Array.get(tries, index), ({ isDone }) => isDone)
    return {
      x: picture.x + (isGiven ? picture.width : 0),
      y: rows.y + index * rows.each,
      width: isGiven ? 0 : picture.width,
      // They touch, and a drawing that is scaled would let a hairline through.
      height: rows.each + (index < moments.length - 1 && !isGiven ? 0.5 : 0)
    }
  })

  return Scene.modify(Scene.empty(width, height), () => ({
    type: "cuts",
    title: "Sixty runs, each cut off a little later, and the picture they give",
    palette: {
      ...inks,
      // Every wire's color is light enough for dark words, on dark paper too.
      "on-wire": { light: "#1b1b1f", dark: "#1b1b1f" },
      ...Record.fromEntries(
        Array.flatMap(works, ({ type }) => [
          [`${type}/full`, wireOnPaper(type)] as const,
          [`${type}/trace`, wireOnPaper(type, 0.22)] as const
        ])
      )
    },
    marks: [
      ...bands,
      {
        _tag: "Path",
        id: "step-lines",
        part: "step-lines",
        role: "group",
        outline: Scene.cubicOutline(
          Array.makeBy(steps.count - 1, (index) => {
            const x = along(whole - 500 - (steps.count - 1 - index) * steps.lasts)
            return { closed: false, points: [x, rows.y, x, rows.y, x, rows.y + done, x, rows.y + done] }
          })
        ),
        paint: { fill: "none", stroke: "canvas", strokeWidth: 1, opacity: 0.45 * shows("steps") }
      },
      Boxes("cuts", cuts, { fill: "text", opacity: shows("cut") }),
      {
        _tag: "Image",
        id: "picture",
        part: "picture",
        role: "group",
        x: picture.x,
        y: rows.y,
        width: picture.width,
        height: tall,
        href: picture.href,
        paint: { opacity: shows("picture") }
      },
      Boxes("missing", missing, { fill: "subtle" }),
      Words("says/loads", { x: along(0), y: rows.y - 7 }, "loads", text, { opacity: shows("loads") }),
      Words("says/steps", { x: along(6800), y: rows.y - 7 }, `${steps.count} steps`, text, {
        anchor: "middle",
        opacity: shows("steps")
      }),
      Words("says/picture", { x: picture.x, y: rows.y - 7 }, says, text, {
        opacity: shows("picture")
      }),
      ...Array.map([0, 5000, 10_000], (at) =>
        Words(`time/${at}`, { x: along(at), y: bottom + 17 }, `${at / 1000} s`, text)
      ),
      Words(
        "says/cut",
        {
          x: along(under.at) - under.away * Math.sin(slope),
          y: rows.y + (under.at / every) * rows.each + under.away * Math.cos(slope)
        },
        "the connection drops",
        text,
        { anchor: "middle", turn: slope, fill: "on-wire", opacity: tries.length > 50 ? shows("cut") : 0 }
      ),
      ...Array.fromOption(
        Option.map(Option.fromUndefinedOr(row), (index): Scene.Mark => ({
          _tag: "Rect",
          id: "pointed",
          part: "pointed",
          role: "group",
          x: 1,
          y: rows.y + index * rows.each - 2.5,
          width: width - 2,
          height: rows.each + 4,
          radius: 3,
          paint: { fill: "none", stroke: "text", strokeWidth: 2 }
        }))
      )
    ]
  }))
}

/** The lines of the picture that are missing in a drawing. */
const gapsIn = ({ marks }: Scene.Scene): string =>
  Array.join(
    Array.map(marks, (mark) =>
      mark.id === "missing" && Predicate.isTagged(mark, "Path")
        ? Array.join(
            Array.map(mark.outline.contours, ({ points }) => `${points[0]}`),
            " "
          )
        : ""
    ),
    ""
  )
const isPointed = ({ marks }: Scene.Scene): boolean => Array.some(marks, ({ id }) => id === "pointed")

/** Other runs take their time to come, for the eye to follow. What someone points at is there at once. */
export const turns: Between = (from, to) =>
  gapsIn(from) === gapsIn(to)
    ? isPointed(from) || isPointed(to)
      ? undefined
      : Transition.between(from, to, { duration: 160 })
    : Transition.between(from, to, { duration: 800 })
