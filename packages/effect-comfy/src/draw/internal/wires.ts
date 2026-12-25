/**
 * Links as the editor draws them in both looks: a curve between two sockets,
 * led through its reroute dots, with a marker half way along each piece. From
 * LiteGraph's `renderLink` and `Reroute` (ComfyUI_frontend 1.61.13).
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import * as Scene from "@effect-diagram/scene/Scene"
import { Array, Number, Option, Record, String } from "effect"
import type { Theme } from "../Theme.ts"
import type { Bend, Box, Link, Point, Reroute } from "../WorkflowView.ts"
import type { Pen } from "./pen.ts"

/** The color of a socket or a link of this type; a list of types has that of its first. */
export const colorOf = (theme: Theme, type: string): Option.Option<string> =>
  Option.flatMap(Array.head(String.split(type, ",")), (first) => Record.get(theme.slots, first))

/** The color of a link of this type. */
export const linkColor = (theme: Theme, type: string): string =>
  Option.getOrElse(colorOf(theme, type), () => theme.link)

/** A link whose sockets are both drawn, and where they are. */
export interface Wire {
  readonly link: Link
  readonly from: Point
  readonly to: Point
}

// One end of a curve: where it is, the way the link runs there, and how far
// that can pull the curve.
interface Knot {
  readonly at: Point
  readonly angle: number
  readonly most: number
}

// How far a dot pulls a curve at most, by ComfyUI's "Reroute spline offset".
const reach = 20

// How far a place that a layout leads a link through pulls it at most.
const bendReach = 45

const angleOf = (a: Point, b: Point): number => Math.atan2(b.y - a.y, b.x - a.x)

const socket = (at: Point): Knot => ({ at, angle: 0, most: Infinity })

// The way links run through each dot: half way between where they come from
// and, on average, where they go next. A hidden link has its part in that.
const anglesOf = (wires: ReadonlyArray<Wire>): Readonly<Record<string, number>> =>
  Record.map(
    Array.groupBy(
      Array.flatMap(wires, ({ from, link: { through }, to }) =>
        Array.map(through, (dot, index) => ({
          id: dot.id,
          coming: angleOf(
            Option.getOrElse(Array.get(through, index - 1), () => from),
            dot
          ),
          going: angleOf(
            dot,
            Option.getOrElse(Array.get(through, index + 1), () => to)
          )
        }))
      ),
      ({ id }) => id
    ),
    (passing) => {
      const { coming } = Array.headNonEmpty(passing)
      const going = Number.sumAll(Array.map(passing, (each) => each.going)) / passing.length
      const turn = (coming - going) / 2
      return coming - (Math.abs(turn) > Math.PI / 2 ? turn + Math.PI : turn)
    }
  )

// The cubic from one knot to the next.
const curveBetween = (a: Knot, b: Knot): ReadonlyArray<number> => {
  const pull = Math.hypot(b.at.x - a.at.x, b.at.y - a.at.y) / 4
  const [out, into] = [Math.min(a.most, pull), Math.min(b.most, pull)]
  return [
    a.at.x,
    a.at.y,
    a.at.x + Math.cos(a.angle) * out,
    a.at.y + Math.sin(a.angle) * out,
    b.at.x - Math.cos(b.angle) * into,
    b.at.y - Math.sin(b.angle) * into,
    b.at.x,
    b.at.y
  ]
}

// The cubics from the first of these knots to the last, end to end.
const curveAlong = (knots: ReadonlyArray<Knot>): ReadonlyArray<number> => {
  const points: Array<number> = []
  let before: Knot | undefined
  for (const knot of knots) {
    if (before !== undefined) {
      const curve = curveBetween(before, knot)
      points.push(...(points.length === 0 ? curve : curve.slice(2)))
    }
    before = knot
  }
  return points
}

const knotsAt = (bends: ReadonlyArray<Bend>): ReadonlyArray<Knot> =>
  Array.map(bends, (at): Knot => ({ at, angle: at.angle, most: bendReach }))

/** The cubics of a link between two sockets by way of some bends, end to end. */
export const curveThrough = (from: Point, to: Point, bends: ReadonlyArray<Bend>): ReadonlyArray<number> =>
  curveAlong([socket(from), ...knotsAt(bends), socket(to)])

/** A piece of a link: from a socket or a dot to the next. */
interface Curve {
  readonly points: ReadonlyArray<number>
  readonly faded: boolean
}

/**
 * A link and the curves it is drawn as. Links that share a dot share the way to
 * it, which the first of them has. `whole` is all of its way, end to end.
 */
interface Route {
  readonly link: Link
  readonly curves: ReadonlyArray<Curve>
  readonly whole: ReadonlyArray<number>
}

/** A dot, and the first link that runs through it. */
interface Dot {
  readonly at: Reroute
  readonly link: Link
  readonly faded: boolean
}

/** What there is to draw of the links that are not hidden. */
export interface Routes {
  readonly links: ReadonlyArray<Route>
  readonly dots: ReadonlyArray<Dot>
}

/** The way that every link takes which is not hidden. */
export const routesOf = (wires: ReadonlyArray<Wire>): Routes => {
  const angles = anglesOf(wires)
  const shown = Array.filter(wires, ({ link }) => !link.hidden)
  // A dot is as strong as the strongest link that runs through it, and so is the
  // way to it.
  const strong = new Set(
    Array.flatMap(shown, ({ link }) => (link.faded ? [] : Array.map(link.through, ({ id }) => id)))
  )
  const dots = new Map<string, Dot>()
  const links = Array.map(shown, ({ from, link, to }): Route => {
    const curves: Array<Curve> = []
    const start = socket(from)
    const passed = Array.map(link.through, (at) => ({
      at,
      angle: Option.getOrElse(Record.get(angles, at.id), () => 0),
      most: reach
    }))
    const last = [...knotsAt(link.bends ?? []), socket(to)]
    let before = start
    for (const knot of passed) {
      const { at } = knot
      if (!dots.has(at.id)) {
        const faded = !strong.has(at.id)
        dots.set(at.id, { at, link, faded })
        curves.push({ points: curveBetween(before, knot), faded })
      }
      before = knot
    }
    const points = curveAlong([before, ...last])
    return {
      link,
      curves: [...curves, { points, faded: link.faded }],
      whole: curveAlong([start, ...passed, ...last])
    }
  })
  return { links, dots: Array.fromIterable(dots.values()) }
}

/** The boxes around the curves, which can go further than what they link: one that runs back leaves to the right. */
export const boxesOf = ({ links }: Routes): ReadonlyArray<Box> =>
  Array.getSomes(
    Array.flatMap(links, ({ curves }) =>
      Array.map(curves, ({ points }) => Option.fromUndefinedOr(Geometry.boxOfFlat(Geometry.flatten(points, 16))))
    )
  )

const drawCurve = (pen: Pen, points: ReadonlyArray<number>, color: string): void => {
  const outline = Scene.cubicOutline([{ points, closed: false }])
  pen.outline(outline, { stroke: "rgba(0,0,0,0.5)", strokeWidth: 7 })
  pen.outline(outline, { stroke: color, strokeWidth: 3 })
  // Of the cubics in it, which are eight numbers and then six more for each.
  const middle = Math.floor((points.length - 2) / 12)
  pen.circle(Geometry.evalAt(points, middle, 0.5), 5, { fill: color })
}

/** Draws what is faded of the links, or all else, and over it the dots they run through. */
export const drawRoutes = (
  pen: Pen,
  { dots, links }: Routes,
  isFaded: boolean,
  colorFor: (type: string) => string
): void => {
  for (const { curves, link } of links) {
    pen.part(`link-${link.id}`, "edge", "", () => {
      for (const { points } of Array.filter(curves, ({ faded }) => faded === isFaded)) {
        drawCurve(pen, points, colorFor(link.type))
      }
    })
  }
  for (const { at, link } of Array.filter(dots, ({ faded }) => faded === isFaded)) {
    pen.part(`reroute-${at.id}`, "edge", "", () => {
      pen.circle(at, 10, { fill: colorFor(link.type), stroke: "rgba(0,0,0,0.5)", strokeWidth: 1 })
      pen.circle(at, 8, { fill: "rgba(255,255,255,0.33)", stroke: "rgba(0,0,0,0.3)", strokeWidth: 1 })
    })
  }
}
