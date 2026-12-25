/**
 * Wires that are tied to what they connect, and things that ride on them.
 * While a stage is on its way from one step to the next, the ends of a wire
 * are where its sockets are by then, so it is laid anew for each frame.
 */
import { Array, Number, Option, Predicate, String } from "effect"
import { Scene } from "effect-diagram"
import type { Box, Ink, Mark } from "../../diagram/shapes.ts"

/** Where a wire ends: at a socket, or in the middle of a side. */
export type End = string | readonly [id: string, side: "left" | "right" | "top" | "bottom"]

const nameOf = (end: End): string => (Predicate.isString(end) ? end : `${end[0]}@${end[1]}`)

/** A wire goes by its two ends, so that what lays it finds them. */
export const wireId = (from: End, to: End): string => `wire ${nameOf(from)} > ${nameOf(to)}`

export const Wire = (
  from: End,
  to: End,
  ink: Ink,
  options: { readonly opacity?: number; readonly wide?: number; readonly dash?: ReadonlyArray<number> } = {}
): Mark => {
  const { dash, opacity = 1, wide = 2 } = options
  const id = wireId(from, to)
  return {
    _tag: "Path",
    id,
    part: id,
    role: "edge",
    outline: Scene.polyline([
      { x: 0, y: 0 },
      { x: 1, y: 0 }
    ]),
    paint: { fill: "none", stroke: ink, strokeWidth: wide, opacity, cap: "round", ...(dash !== undefined && { dash }) }
  }
}

const separator = " on wire "

type Boxed = Extract<Mark, { readonly _tag: "Rect" | "Image" }>
const isBoxed = (mark: Mark): mark is Boxed => Predicate.isTagged(mark, "Rect") || Predicate.isTagged(mark, "Image")

/** Something on a wire, which is `share` of the way along it. */
export const riding = (mark: Mark, wire: string, share: number): Mark => {
  const id = `${mark.id} on ${wire}`
  return Predicate.isTagged(mark, "Ellipse")
    ? { ...mark, id, part: id, cx: share, cy: 0 }
    : isBoxed(mark)
      ? { ...mark, id, part: id, x: share, y: 0 }
      : mark
}

const boxOf = (mark: Mark): Option.Option<Box> =>
  Predicate.isTagged(mark, "Ellipse")
    ? Option.some({ x: mark.cx - mark.rx, y: mark.cy - mark.ry, width: 2 * mark.rx, height: 2 * mark.ry })
    : isBoxed(mark)
      ? Option.some({ x: mark.x, y: mark.y, width: mark.width, height: mark.height })
      : Option.none()

/** Where a wire is tied, and the way it leaves from there. */
interface Tie extends Scene.Point {
  readonly toX: number
  readonly toY: number
}

const tieAt = ({ height, width, x, y }: Box, side: string | undefined, isEnd: boolean): Tie => {
  const [middle, center] = [x + width / 2, y + height / 2]
  switch (side) {
    case "left":
      return { x, y: center, toX: -1, toY: 0 }
    case "right":
      return { x: x + width, y: center, toX: 1, toY: 0 }
    case "top":
      return { x: middle, y, toX: 0, toY: -1 }
    case "bottom":
      return { x: middle, y: y + height, toX: 0, toY: 1 }
    default:
      return { x: middle, y: center, toX: isEnd ? -1 : 1, toY: 0 }
  }
}

type Curve = readonly [start: Scene.Point, bend: Scene.Point, turn: Scene.Point, end: Scene.Point]

const curveOf = (from: Tie, to: Tie): Curve => {
  const [across, down] = [Math.abs(to.x - from.x), Math.abs(to.y - from.y)]
  const bend = from.toY === 0 ? Math.max(across * 0.5, Math.min(down * 0.35, 26)) : Math.max(down * 0.5, 6)
  const reached = ({ toX, toY, x, y }: Tie): Scene.Point => ({ x: x + toX * bend, y: y + toY * bend })
  return [from, reached(from), reached(to), to]
}

const pointAlong = ([a, b, c, d]: Curve, share: number): Scene.Point => {
  const [s, t] = [1 - share, share]
  const mix = (at: (point: Scene.Point) => number) =>
    s ** 3 * at(a) + 3 * s ** 2 * t * at(b) + 3 * s * t ** 2 * at(c) + t ** 3 * at(d)
  return { x: mix(({ x }) => x), y: mix(({ y }) => y) }
}

/** Puts the wires, and what rides on them, where they belong at this moment. */
export const laid = (scene: Scene.Scene): Scene.Scene => {
  const boxes = new Map(
    Array.getSomes(Array.map(scene.marks, (mark) => Option.map(boxOf(mark), (box) => [mark.id, box] as const)))
  )
  const tie = (name: string, isEnd: boolean): Option.Option<Tie> => {
    const [id, side] = String.split(name, "@")
    return Option.map(Option.fromUndefinedOr(boxes.get(id)), (box) => tieAt(box, side, isEnd))
  }
  const curveAt = (wire: string): Option.Option<Curve> => {
    const [from, to = ""] = String.split(wire, " > ")
    return Option.map(Option.all([tie(from, false), tie(to, true)]), ([one, other]) => curveOf(one, other))
  }
  const onWire = (wire: string, share: number): Scene.Point =>
    Option.match(curveAt(wire), {
      onNone: () => ({ x: 0, y: 0 }),
      onSome: (curve) => pointAlong(curve, Number.clamp(share, { minimum: 0, maximum: 1 }))
    })
  return Scene.modify(scene, ({ marks }) => ({
    marks: Array.map(marks, (mark): Mark => {
      if (Predicate.isTagged(mark, "Path") && String.startsWith(mark.id, "wire ")) {
        return Option.match(curveAt(String.slice(mark.id, 5)), {
          onNone: () => ({ ...mark, paint: { ...mark.paint, opacity: 0 } }),
          onSome: ([a, b, c, d]) => ({
            ...mark,
            outline: Scene.cubicOutline([{ points: [a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y], closed: false }])
          })
        })
      }
      const [, wire] = String.split(mark.id, separator)
      if (wire === undefined) {
        return mark
      }
      if (Predicate.isTagged(mark, "Ellipse")) {
        const { x, y } = onWire(wire, mark.cx)
        return { ...mark, cx: x, cy: y }
      }
      if (isBoxed(mark)) {
        const { x, y } = onWire(wire, mark.x)
        return { ...mark, x: x - mark.width / 2, y: y - mark.height / 2 }
      }
      return mark
    })
  }))
}
