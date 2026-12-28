/**
 * A line drawn around a thing, pulled onto the edge of the thing.
 *
 * A hand draws around a thing at some distance from it. From every place on the line
 * one looks inwards for an edge, with the ground in front of it: what looks like the
 * colours just outside the line is not the thing. The best edge at each place would
 * jump about: what is taken is the cheapest closed path through all of them, which
 * follows the nearest clear edge and bends little on the way. So an edge that is too
 * faint to be seen at one place is found from what is clear on both sides of it, and
 * where there is none at all the part ends near the line, as it was drawn.
 *
 * @since 0.0.0
 */
import { Array } from "effect"
import type { Planes } from "./colour.ts"
import type { Gesture } from "./Picture.ts"

type Points = Gesture["points"]

/** A photo a little smoothed, in which edges are looked for. */
interface Field {
  readonly width: number
  readonly height: number
  readonly calm: Planes
}

// How far apart the places on the line are from which one looks for an edge.
const SPACING = 2

// An edge this strong, as a share of the strongest that is seen from the same place, is as good as any: the outline of
// a thing is often fainter than a seam or a glint on it.
const CLEAR = 0.25

// Where even the strongest edge is weaker than this there is only noise.
const FAINT = 18

// What it costs to leave the nearest edge for one that lies all the way in, when an edge itself is worth 1.
const FAR = 1.1

// What it costs to come one pixel nearer to the line, or go one further from it, on the way to the next place.
const BEND = 0.12

// Where the colours of the ground are taken from: so many places along the line on both sides, and so far outside it.
const ALONG = 24
const OUTSIDE = [2, 6, 10, 14]

// Colours that differ by less than the first look the same, and by more than the second they don't.
const SAME = 4
const OTHER = 10

// How many pixels behind an edge are looked at, and what it costs when all of them look like the ground. A pale rim in
// front of something pale has to be found all the same, so it is less than an edge is worth.
const BEHIND = 12
const GROUND = 0.25

// What it costs to go on to the edge of the photo where that is near: more than a clear edge, and less than none.
const RIM = 0.35

/**
 * The pixels inside the thing that a line goes around: 1 inside, 0 outside.
 *
 * @since 0.0.0
 * @category pointing
 */
export const within = (field: Field, points: Points): Uint8Array =>
  insideOf(pulled(field, points), field.width, field.height)

const pulled = (field: Field, points: Points): Points => {
  const { height, width } = field
  const line = [...placesOn([...points, points[0]!], SPACING)]
  if (line.length < 8) {
    return points
  }
  const deepest = deepestIn(insideOf(points, width, height), width, height)
  const reach = Math.max(8, Math.min(140, Math.round(0.75 * deepest)))
  // A quick hand also cuts a little into the thing.
  const beyond = Math.max(3, Math.min(8, Math.round(reach / 8)))
  const sides = inwards(line, Math.max(2, Math.min(line.length >> 3, reach >> 2)))
  const places = Array.map(line, ({ x, y }, index): Place => ({ x, y, ...sides[index]! }))
  const rims = Array.map(places, (place) => rimAt(field, place))
  const depths = reach + beyond + 1
  const costs = new Float32Array(places.length * depths)
  for (const [index, place] of places.entries()) {
    const seen = { near: groundAt(field, places, index), isRim: rims[index]! < Infinity }
    costs.set(costsAt(field, { ...place, ...seen }, reach, beyond), index * depths)
  }
  const ring = Array.map(cheapestRing(costs, depths), (at, index) =>
    at === 0 && rims[index]! < Infinity ? -1 - rims[index]! : at - beyond
  )
  return Array.map(places, ({ sideX, sideY, x, y }, index) => {
    // Five neighbours together, since a pixel up or down means nothing.
    let depth = 0
    for (let by = -2; by <= 2; by++) {
      depth += ring.at((index + by) % ring.length)! / 5
    }
    return [x + sideX * depth, y + sideY * depth]
  })
}

interface Place {
  readonly x: number
  readonly y: number
  readonly sideX: number
  readonly sideY: number
}

// The way in at each place. It is taken from the line for `wide` places on both sides, so that it turns slowly around a
// corner: otherwise what is looked at jumps there.
const inwards = (places: ReadonlyArray<Place>, wide: number): ReadonlyArray<Pick<Place, "sideX" | "sideY">> => {
  let area = 0
  for (const [index, { x, y }] of places.entries()) {
    const before = places.at(index - 1)!
    area += before.x * y - x * before.y
  }
  const turn = area > 0 ? 1 : -1
  return Array.map(places, (_, index) => {
    const before = places.at(index - wide)!
    const after = places[(index + wide) % places.length]!
    const length = Math.max(1e-6, Math.hypot(after.x - before.x, after.y - before.y))
    return { sideX: (-turn * (after.y - before.y)) / length, sideY: (turn * (after.x - before.x)) / length }
  })
}

// How far outside the line the photo ends, where that is near. A hand that follows the edge of the photo stays a little
// inside it.
const rimAt = ({ height, width }: Field, { sideX, sideY, x, y }: Place): number => {
  const across = sideX > 0.3 ? x / sideX : sideX < -0.3 ? (width - 1 - x) / -sideX : Infinity
  const down = sideY > 0.3 ? y / sideY : sideY < -0.3 ? (height - 1 - y) / -sideY : Infinity
  const rim = Math.min(across, down)
  return rim < Math.max(width, height) / 75 ? rim : Infinity
}

// The colours of the ground near one place: lightness, redness and yellowness of each, one after the other.
const groundAt = (field: Field, places: ReadonlyArray<Place>, index: number): Float32Array => {
  const ground: Array<number> = []
  for (let by = -ALONG; by <= ALONG; by += 3) {
    const { sideX, sideY, x, y } = places.at((index + by) % places.length)!
    for (const out of OUTSIDE) {
      const [atX, atY] = [x - sideX * out, y - sideY * out]
      if (atX >= 0 && atY >= 0 && atX < field.width && atY < field.height) {
        ground.push(...colourOf(field, atX, atY))
      }
    }
  }
  return Float32Array.from(ground)
}

// How much a colour looks like the ground: 1 when it is found there, 0 when nothing there comes near. It is the third
// nearest that counts, since a speck says nothing.
const likeness = (ground: Float32Array, [lightness, redness, yellowness]: Seen): number => {
  let [first, second, third] = [Infinity, Infinity, Infinity]
  for (let at = 0; at < ground.length; at += 3) {
    const by = (ground[at]! - lightness) ** 2 + (ground[at + 1]! - redness) ** 2 + (ground[at + 2]! - yellowness) ** 2
    if (by < first) {
      third = second
      second = first
      first = by
    } else if (by < second) {
      third = second
      second = by
    } else if (by < third) {
      third = by
    }
  }
  return Math.max(0, Math.min(1, (OTHER - Math.sqrt(third)) / (OTHER - SAME)))
}

// What it costs to end the part at each depth behind one place, from `beyond` outside the line to `reach` inside.
const costsAt = (
  field: Field,
  { isRim, near, sideX, sideY, x, y }: Place & { readonly near: Float32Array; readonly isRim: boolean },
  reach: number,
  beyond: number
): Float32Array => {
  const costs = new Float32Array(reach + beyond + 1)
  const seen = Array.makeBy(costs.length + BEHIND, (at) =>
    colourOf(field, x + sideX * (at - beyond), y + sideY * (at - beyond))
  )
  const like = Array.map(seen, (colour) => likeness(near, colour))
  const edges = costs.map((_, at) => apart(seen[Math.max(0, at - 2)]!, seen[at + 2]!))
  const most = edges.reduce((strongest, edge) => Math.max(strongest, edge), FAINT)
  let taken = Array.reduce(Array.take(like, BEHIND), 0, (sum, each) => sum + each)
  return costs.map((_, at) => {
    const depth = at - beyond
    const far = depth < 0 ? (-3 * depth) / reach : depth / reach
    // An edge is seen from some pixels away already. It is where it is strongest.
    const peak = edges.subarray(Math.max(0, at - 2), at + 3).reduce((strongest, edge) => Math.max(strongest, edge), 1)
    const edge = 1 - Math.min(1, edges[at]! / (CLEAR * most)) * (edges[at]! / peak)
    const ground = GROUND * (taken / BEHIND)
    taken += like[at + BEHIND]! - like[at]!
    // Where the line runs next to the edge of the photo, the thing goes on behind that.
    return (at === 0 && isRim ? RIM : edge + FAR * far) + ground
  })
}

// The cheapest way around, as a depth at each place. It goes around twice, so that the second time it starts where it
// has to end.
const cheapestRing = (costs: Float32Array, depths: number): ReadonlyArray<number> => {
  const places = costs.length / depths
  const from = new Int8Array(2 * places * depths)
  let sums = new Float32Array(depths)
  for (let step = 0; step < 2 * places; step++) {
    const next = new Float32Array(depths)
    for (let depth = 0; depth < depths; depth++) {
      let least = Infinity
      for (let by = Math.max(-2, -depth); by <= Math.min(2, depths - 1 - depth); by++) {
        const sum = sums[depth + by]! + BEND * Math.abs(by)
        if (sum < least) {
          least = sum
          from[step * depths + depth] = by
        }
      }
      next[depth] = least + costs[(step % places) * depths + depth]!
    }
    sums = next
  }
  let depth = sums.indexOf(Math.min(...sums))
  const ring: Array<number> = []
  for (let step = 2 * places - 1; step >= places; step--) {
    ring[step - places] = depth
    depth += from[step * depths + depth]!
  }
  return ring
}

// How far the middle of what is inside lies from the line.
const deepestIn = (inside: Uint8Array, width: number, height: number): number => {
  const depth = new Float32Array(inside.length)
  const DIAGONAL = Math.SQRT2
  for (let at = 0; at < depth.length; at++) {
    const x = at % width
    if (inside[at] === 1) {
      // The edge of the photo is no line: a thing that it cuts off goes on behind it.
      depth[at] = Math.min(
        x > 0 ? depth[at - 1]! + 1 : Infinity,
        at >= width ? depth[at - width]! + 1 : Infinity,
        x > 0 && at >= width ? depth[at - width - 1]! + DIAGONAL : Infinity,
        x < width - 1 && at >= width ? depth[at - width + 1]! + DIAGONAL : Infinity
      )
    }
  }
  let most = 0
  for (let at = depth.length - 1; at >= 0; at--) {
    const x = at % width
    const isLast = at >= width * (height - 1)
    if (inside[at] === 1) {
      depth[at] = Math.min(
        depth[at]!,
        x < width - 1 ? depth[at + 1]! + 1 : Infinity,
        isLast ? Infinity : depth[at + width]! + 1,
        x < width - 1 && !isLast ? depth[at + width + 1]! + DIAGONAL : Infinity,
        x > 0 && !isLast ? depth[at + width - 1]! + DIAGONAL : Infinity
      )
      most = Number.isFinite(depth[at]!) ? Math.max(most, depth[at]!) : most
    }
  }
  return most
}

// The pixels inside a closed line, also where it crosses itself: 1 inside, 0 outside.
const insideOf = (points: Points, width: number, height: number): Uint8Array => {
  const inside = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    const crossings: Array<readonly [x: number, way: number]> = []
    for (const [index, [toX, toY]] of points.entries()) {
      const [fromX, fromY] = points.at(index - 1)!
      if (fromY <= y !== toY <= y) {
        crossings.push([fromX + ((toX - fromX) * (y - fromY)) / (toY - fromY), fromY <= y ? 1 : -1])
      }
    }
    crossings.sort(([one], [other]) => one - other)
    let around = 0
    for (const [index, [x, way]] of crossings.entries()) {
      around += way
      if (around !== 0) {
        const next = crossings[index + 1]?.[0] ?? x
        inside.fill(
          1,
          y * width + Math.max(0, Math.ceil(x)),
          y * width + Math.max(0, Math.min(width, Math.floor(next) + 1))
        )
      }
    }
  }
  return inside
}

type Seen = readonly [lightness: number, redness: number, yellowness: number]

/**
 * The colour of a photo at a place between its pixels, or at the nearest one inside it.
 *
 * @since 0.0.0
 * @category reading
 */
export const colourOf = ({ calm, height, width }: Field, x: number, y: number): Seen => {
  const row = Math.max(0, Math.min(height - 1, Math.round(y)))
  const at = row * width + Math.max(0, Math.min(width - 1, Math.round(x)))
  return [calm[0][at]!, calm[1][at]!, calm[2][at]!]
}

/**
 * How different two colours look. Neighbours under 5 look the same.
 *
 * @since 0.0.0
 * @category reading
 */
export const apart = (one: Seen, other: Seen): number =>
  Math.hypot(one[0] - other[0], one[1] - other[1], one[2] - other[2])

/**
 * Places on a line that are equally far from each other, with the direction to its side. A quick hand gives few points
 * with long ways between them.
 *
 * @since 0.0.0
 * @category reading
 */
export const placesOn = function* (points: Points, spacing: number): Generator<Place> {
  let next = spacing / 2
  for (let index = 1; index < points.length; index++) {
    const [fromX, fromY] = points[index - 1]!
    const [toX, toY] = points[index]!
    const length = Math.hypot(toX - fromX, toY - fromY)
    for (; next < length; next += spacing) {
      const share = next / length
      yield {
        x: fromX + share * (toX - fromX),
        y: fromY + share * (toY - fromY),
        sideX: (toY - fromY) / length,
        sideY: (fromX - toX) / length
      }
    }
    next -= length
  }
}
