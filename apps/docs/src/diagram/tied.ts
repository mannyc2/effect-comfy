/**
 * Wires that stay on their nodes while a workflow's drawing turns into another
 * one. A transition moves a line by turning it, or even by turning it round,
 * which suits a shape. The ends of a wire would leave their sockets that way,
 * so here every point of a wire goes straight to where it is to be, as the
 * nodes do.
 */
import { Array, Option, Record, String, Predicate } from "effect"
import { Scene } from "effect-diagram"
import type { Point } from "../data/Doc.ts"

/** A line of curves: its first point, then three points for each curve. */
type Line = readonly [start: Point, ...rest: ReadonlyArray<Point>]

const isOfWire = (mark: Scene.Mark): boolean => String.startsWith(mark.part ?? "", "link-")

const between = (from: Point, to: Point, share: number): Point => ({
  x: from.x + (to.x - from.x) * share,
  y: from.y + (to.y - from.y) * share
})

const lineOf = (mark: Scene.Mark): Option.Option<Line> => {
  const contour =
    Predicate.isTagged(mark, "Path") && mark.outline.contours.length === 1 ? mark.outline.contours[0] : undefined
  const points = Array.map(Array.chunksOf(contour?.points ?? [], 2), ([x, y = 0]): Point => ({ x, y }))
  return Array.isReadonlyArrayNonEmpty(points) ? Option.some(points) : Option.none()
}

const curvesOf = ([start, ...rest]: Line) =>
  Array.map(Array.chunksOf(rest, 3), ([bend, turn = bend, end = turn], index) => ({
    start: rest[index * 3 - 1] ?? start,
    bend,
    turn,
    end
  }))
type Curve = ReturnType<typeof curvesOf>[number]

const lengthOf = ({ end, start }: Curve): number => Math.hypot(end.x - start.x, end.y - start.y)

/** The same curve as two, the first with this share of it. */
const cut = ({ bend, end, start, turn }: Curve, share: number): readonly [before: Curve, after: Curve] => {
  const [one, two, three] = [between(start, bend, share), between(bend, turn, share), between(turn, end, share)]
  const [four, five] = [between(one, two, share), between(two, three, share)]
  const middle = between(four, five, share)
  return [
    { start, bend: one, turn: four, end: middle },
    { start: middle, bend: five, turn: three, end }
  ]
}

/** The same line with this many curves, by cutting the longest ones in half. */
const withCurves = (curves: ReadonlyArray<Curve>, count: number): ReadonlyArray<Curve> => {
  if (curves.length >= count || curves.length === 0) {
    return curves
  }
  const longest = Array.reduce(curves, 0, (best, curve, index) => {
    const known = curves[best]
    return known !== undefined && lengthOf(curve) > lengthOf(known) ? index : best
  })
  return withCurves(
    Array.flatMap(curves, (curve, index) => (index === longest ? cut(curve, 0.5) : [curve])),
    count
  )
}

/** The point that is `at` along the curves: 2.5 is halfway along the third. */
const pointAt = (curves: ReadonlyArray<Curve>, at: number): Point => {
  const index = Math.min(Math.floor(at), curves.length - 1)
  const curve = curves[index]
  return curve === undefined ? { x: 0, y: 0 } : cut(curve, at - index)[0].end
}

const steps = 32

/** Where along the curves a point on them is. */
const placeOf = (curves: ReadonlyArray<Curve>, point: Point): number => {
  const places = Array.makeBy(curves.length * steps + 1, (step) => step / steps)
  const away = (at: number): number => {
    const { x, y } = pointAt(curves, at)
    return Math.hypot(x - point.x, y - point.y)
  }
  return Array.reduce(places, 0, (best, at) => (away(at) < away(best) ? at : best))
}

const pointsOf = (curves: ReadonlyArray<Curve>): ReadonlyArray<number> => {
  const [first] = curves
  return first === undefined
    ? []
    : [
        first.start.x,
        first.start.y,
        ...Array.flatMap(curves, ({ bend, end, turn }) => [bend.x, bend.y, turn.x, turn.y, end.x, end.y])
      ]
}

/** One wire in both drawings, with as many curves in one as in the other. */
type Wire = ReadonlyArray<readonly [before: Curve, after: Curve]>

const wireAt = (wire: Wire, share: number): ReadonlyArray<Curve> =>
  Array.map(wire, ([before, after]) => ({
    start: between(before.start, after.start, share),
    bend: between(before.bend, after.bend, share),
    turn: between(before.turn, after.turn, share),
    end: between(before.end, after.end, share)
  }))

const wireBetween = (before: Scene.Mark, after: Scene.Mark): Option.Option<Wire> =>
  Option.map(Option.all([lineOf(before), lineOf(after)]), (lines) => {
    const [one, other] = [curvesOf(lines[0]), curvesOf(lines[1])]
    const count = Math.max(one.length, other.length)
    return Array.zip(withCurves(one, count), withCurves(other, count))
  })

/** Lays the wires anew in what is between two drawings, both with the names of `named`. */
export const tied = (from: Scene.Scene, to: Scene.Scene) => {
  const later = Record.fromEntries(Array.map(to.marks, (mark) => [mark.id, mark]))
  const pairs = Array.getSomes(
    Array.map(
      Array.filter(from.marks, (each) => isOfWire(each)),
      (before) => Option.map(Record.get(later, before.id), (after) => ({ after, before }))
    )
  )
  const wires = Array.getSomes(
    Array.map(pairs, ({ after, before }) =>
      Option.map(wireBetween(before, after), (wire) => ({ id: before.id, part: before.part, wire }))
    )
  )
  const lines = Record.fromEntries(Array.map(wires, ({ id, wire }) => [id, wire]))
  /** The dot in the middle of a wire, by where it is along the wire before and after. */
  const dots = Record.fromEntries(
    Array.flatMap(pairs, ({ after, before }) => {
      const wire = Option.getOrUndefined(
        Option.map(
          Array.findFirst(wires, ({ part }) => part === before.part),
          (each) => each.wire
        )
      )
      return !Predicate.isTagged(before, "Ellipse") || !Predicate.isTagged(after, "Ellipse") || wire === undefined
        ? []
        : [
            [
              before.id,
              {
                wire,
                from: placeOf(wireAt(wire, 0), { x: before.cx, y: before.cy }),
                to: placeOf(wireAt(wire, 1), { x: after.cx, y: after.cy })
              }
            ] as const
          ]
    })
  )
  return (scene: Scene.Scene, share: number): Scene.Scene =>
    Scene.modify(scene, ({ marks }) => ({
      marks: Array.map(marks, (mark): Scene.Mark => {
        const line = Option.getOrUndefined(Record.get(lines, mark.id))
        const dot = Option.getOrUndefined(Record.get(dots, mark.id))
        if (Predicate.isTagged(mark, "Path") && line !== undefined) {
          const points = pointsOf(wireAt(line, share))
          return { ...mark, outline: { ...mark.outline, contours: [{ points, closed: false }] } }
        }
        if (Predicate.isTagged(mark, "Ellipse") && dot !== undefined) {
          const { x, y } = pointAt(wireAt(dot.wire, share), dot.from + (dot.to - dot.from) * share)
          return { ...mark, cx: x, cy: y }
        }
        return mark
      })
    }))
}
