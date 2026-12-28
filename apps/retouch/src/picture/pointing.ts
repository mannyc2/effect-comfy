/**
 * Finding the part of a photo that a person means from a rough gesture: a tap on
 * it, a loose rub over it, or a line around it.
 *
 * Every gesture is read the same way. It says something about each pixel: likely
 * meant or likely not, from where the pointer went and from the colours that are
 * common there and rare around it. Then the pieces of the photo are taken or left
 * so that they agree with that as well as they can, while it costs something to end
 * the part where the photo shows no edge.
 *
 * @since 0.0.0
 */
import { eachPlane, type Planes, seen, smoothed } from "./colour.ts"
import { apart, colourOf, placesOn, within } from "./line.ts"
import type { Gesture, Matte, Picture, Region } from "./Picture.ts"
import { type Pieces, piecesOf } from "./pieces.ts"

export { fine } from "./fine.ts"

/**
 * A photo made ready for pointing at it.
 *
 * @since 0.0.0
 * @category models
 */
export interface Ground {
  readonly width: number
  readonly height: number
  readonly pieces: Pieces
  /** The photo a little smoothed. */
  readonly calm: Planes
  /** Which of `COLOURS` each pixel has. */
  readonly colourAt: Uint16Array
  /** What the last call worked out, so that a stroke that is still growing does not repeat the gestures before it. */
  readonly memory: Array<{ readonly gesture: Gesture; readonly taken: Taken }>
}

// For each patch, or for each pixel, 1 when it is in the part, 0 when it is not.
type Taken = Uint8Array

// For each patch how much speaks for taking it, summed over its pixels, or against
// it when that is below 0.
type Gain = Float64Array

/**
 * Makes a photo ready, once. It should be about 1,000 to 1,200 pixels on its long
 * side: smaller loses laces and stitches, and larger takes longer for nothing,
 * since `fine` finds the exact edge in the full-size photo.
 *
 * @since 0.0.0
 * @category pointing
 */
export const prepare = (small: Picture): Ground => {
  const { height, width } = small
  const planes = seen(small)
  const calm = eachPlane(planes, (plane) => smoothed(plane, width, height))
  const [lightness, redness, yellowness] = calm
  const colourAt = new Uint16Array(width * height)
  for (let at = 0; at < colourAt.length; at++) {
    colourAt[at] = (shade(lightness[at]!) * SHADES + shade(redness[at]! + 60)) * SHADES + shade(yellowness[at]! + 60)
  }
  return { width, height, pieces: piecesOf(planes, width, height), calm, colourAt, memory: [] }
}

// Colours are told apart in steps of 5, which is about where two neighbours begin
// to look like two colours.
const SHADES = 24
const COLOURS = SHADES ** 3
const shade = (value: number): number => Math.max(0, Math.min(SHADES - 1, Math.floor(value / 5)))

/**
 * The part that the gestures mean, at the size of the picture the ground was made
 * from. They are followed in order: each adds what it means to the part, or takes
 * it away again. A second tap on the same place takes the next larger thing.
 *
 * @since 0.0.0
 * @category pointing
 */
export const point = (ground: Ground, gestures: ReadonlyArray<Gesture>): Matte => {
  const { height, memory, width } = ground
  let known = 0
  while (known < memory.length && known < gestures.length && alike(memory[known]!.gesture, gestures[known]!)) {
    known++
  }
  memory.length = known
  for (let index = known; index < gestures.length; index++) {
    const gesture = gestures[index]!
    const before = memory[index - 1]?.taken ?? new Uint8Array(width * height)
    memory.push({ gesture, taken: followed(ground, before, gesture, tapsBefore(gestures, index)) })
  }
  return softened(memory.at(-1)?.taken ?? new Uint8Array(width * height), width, height)
}

// Gestures that reached a worker are copies, so they are compared by what they say.
const alike = (one: Gesture, other: Gesture): boolean => {
  if (
    one.kind !== other.kind ||
    one.take !== other.take ||
    one.radius !== other.radius ||
    one.points.length !== other.points.length
  ) {
    return false
  }
  for (const [index, [x, y]] of one.points.entries()) {
    const [otherX, otherY] = other.points[index]!
    if (x !== otherX || y !== otherY) {
      return false
    }
  }
  return true
}

// How many taps in a row just before this one were on the same place.
const tapsBefore = (gestures: ReadonlyArray<Gesture>, index: number): number => {
  const { kind, points, radius, take } = gestures[index]!
  let taps = 0
  for (let before = index - 1; before >= 0; before--) {
    const earlier = gestures[before]!
    const [x, y] = earlier.points[0]!
    const near = Math.hypot(x - points[0]![0], y - points[0]![1]) <= Math.max(8, radius)
    if (kind !== "tap" || earlier.kind !== "tap" || earlier.take !== take || !near) {
      break
    }
    taps++
  }
  return taps
}

const followed = (ground: Ground, taken: Taken, gesture: Gesture, taps: number): Taken => {
  const { pieces } = ground
  if (gesture.kind === "loop") {
    // A line around something is a promise: all that is inside it is meant, whatever it looks like.
    const inside = within(ground, gesture.points)
    return taken.map((is, at) => (inside[at] === 1 ? (gesture.take ? 1 : 0) : is))
  }
  const before = mostly(pieces, taken)
  // What is in the part already, or out of it already when the gesture takes away,
  // is not in question any more: it says nothing about what is meant or not.
  const open = before.map((is) => (is === (gesture.take ? 1 : 0) ? 0 : 1))
  const gain = gesture.kind === "tap" && gesture.take ? tapped(ground, gesture, taps) : rubbed(ground, open, gesture)
  const found = settled(pieces, gain)
  // Of what goes only that says how large a crumb in it may be which was there: a panel that is tapped away leaves
  // the lace across it.
  const meant = filled(pieces, gesture.take ? found : found.map((is, patch) => is & before[patch]!))
  return taken.map((is, at) => (meant[pieces.patchAt[at]!] === 1 ? (gesture.take ? 1 : 0) : is))
}

// The patches that are for the most part taken. A line cuts through some.
const mostly = ({ patchAt, patches, size }: Pieces, taken: Taken): Taken => {
  const pixels = new Uint32Array(patches)
  for (const [at, is] of taken.entries()) {
    pixels[patchAt[at]!] = pixels[patchAt[at]!]! + is
  }
  return Uint8Array.from(pixels, (count, patch) => (2 * count > size[patch]! ? 1 : 0))
}

// -----------------------------------------------------------------------------
// What a gesture says about each patch
// -----------------------------------------------------------------------------

// How sure a pixel's colour, or its place in the middle of a stroke, can make us.
// Both are logarithms of odds: 3 is 20 to 1, and 2 is 7 to 1.
const COLOUR = 3
const MIDDLE = 2

// What each pixel costs that is taken although nothing speaks for it, so that a
// thing is not taken much larger than its edges ask for.
const IDLE = 0.03

// The same for what is taken away again. That is a correction of one place, and without a price for the rest
// all of the part would go, since the edge of the photo costs nothing to cut along.
const LOCAL = 0.5

/**
 * A person rubs loosely, with a brush wider than a lace, so much of what is under
 * the brush is not meant. The middle of the stroke says "surely" and its width
 * "maybe". What tells the two apart is colour: a colour that is common under the
 * middle of the stroke and rare further out is the thing's.
 *
 * When no colour is, the brush was inside something larger than itself. Then only
 * the edges decide, and the whole of it is taken.
 */
const rubbed = (ground: Ground, open: Uint8Array, { points, radius, take }: Gesture): Gain => {
  const { colourAt, pieces } = ground
  const { patchAt } = pieces
  const reach = 3 * radius
  const band = bandAlong(points, reach, radius / 3, ground)
  const here = new Float32Array(COLOURS)
  const around = new Float32Array(COLOURS)
  eachIn(band, ground.width, (at, distance) => {
    if (open[patchAt[at]!] === 1 && distance <= reach) {
      const colour = colourAt[at]!
      if (distance < radius) {
        here[colour] = here[colour]! + Math.exp(-((distance / radius / 0.5) ** 2))
      } else if (distance > 1.2 * radius) {
        around[colour] = around[colour]! + 1
      }
    }
  })
  // Inside something larger than the brush colours only differ by chance: a glint, a crease.
  const { clear, odds } = isThin(ground, points, radius)
    ? opposed(here, around)
    : { clear: 0, odds: new Float32Array(COLOURS) }
  const beyond = -clear * COLOUR - (1 - clear) * (take ? IDLE : LOCAL)
  const gain = Float64Array.from(pieces.size.subarray(0, pieces.patches), (size, patch) =>
    open[patch] === 1 ? beyond * size : 0
  )
  eachIn(band, ground.width, (at, distance) => {
    const patch = patchAt[at]!
    if (open[patch] === 1 && distance <= reach) {
      const out = distance / radius
      const place = out < 1 ? MIDDLE * (1 - out * out) : (beyond * (out - 1)) / 2
      gain[patch] = gain[patch]! + odds[colourAt[at]!]! + place - beyond
    }
  })
  return gain
}

// Whether what was rubbed over is narrower than the brush, such as a lace: then, across the stroke, there is a
// colour near its middle that differs from those on both sides of it. A good third of the places on the way have to
// say so: where a white lace crosses a white edge it does not.
const isThin = (ground: Ground, points: Gesture["points"], radius: number): boolean => {
  let places = 0
  let thin = 0
  for (const { sideX, sideY, x, y } of placesOn(points, radius / 3)) {
    const across = (by: number) => colourOf(ground, x + sideX * by * radius, y + sideY * by * radius)
    const [left, right] = [across(-1.8), across(1.8)]
    let most = 0
    for (let by = -0.8; by <= 0.8; by += 0.2) {
      const here = across(by)
      most = Math.max(most, Math.min(apart(here, left), apart(here, right)))
    }
    places++
    thin += most >= THIN ? 1 : 0
  }
  return places === 0 || thin >= places * 0.37
}

// How much a lace has to differ from what is on both sides of it.
const THIN = 16

/**
 * Of all the pieces that hold the place that was tapped, from the patch itself to
 * the whole photo, the one that looks most like a thing: the line around it is
 * strong and those inside it are weak. Large ones are preferred to small ones, or a
 * tap on a label would take a letter, and ones cut off by the edge of the photo
 * count for less, because the background is.
 */
const tapped = ({ pieces, width }: Ground, { points }: Gesture, taps: number): Gain => {
  const { count, cropped, inner, outer, parent, patchAt, patches, price, size } = pieces
  const [x, y] = points[0]!
  const things: Array<{ readonly piece: number; readonly score: number }> = []
  for (let piece = patchAt[Math.floor(y) * width + Math.floor(x)]!; parent[piece] !== -1; piece = parent[piece]!) {
    const contrast = Math.log((outer[piece]! + 1) / (inner[piece]! + 1))
    const lasting = Math.log((inner[parent[piece]!]! + 1) / (inner[piece]! + 1))
    const large = Math.log(Math.min(size[piece]!, 0.12 * patchAt.length))
    const cut = Math.max(0, cropped[piece]! - 0.1)
    things.push({ piece, score: contrast + 0.15 * lasting + 0.23 * large - 2 * cut })
  }
  const best = (least: number): number | undefined => {
    let found: { readonly piece: number; readonly score: number } | undefined
    for (const thing of things) {
      if (size[thing.piece]! >= least && (found === undefined || thing.score > found.score)) {
        found = thing
      }
    }
    return found?.piece
  }
  let chosen = best(0)
  for (let tap = 0; tap < taps && chosen !== undefined; tap++) {
    chosen = best(1.25 * size[chosen]!) ?? chosen
  }
  // Enough for each pixel that a small thing with a faint edge is not given up.
  const sure = chosen === undefined ? 0 : Math.max(1, (2 * price[chosen]!) / size[chosen]!)
  const belongs = new Uint8Array(count)
  const gain = new Float64Array(patches)
  for (let piece = count - 1; piece >= 0; piece--) {
    belongs[piece] = piece === chosen || belongs[parent[piece]!] === 1 ? 1 : 0
    if (piece < patches) {
      gain[piece] = size[piece]! * (belongs[piece] === 1 ? sure : -IDLE)
    }
  }
  return gain
}

// Splits colours in those that are common here and those that are common around it,
// at the middle between the two groups. `clear` is 0 when there are no two groups:
// what is here looks like what is around it.
const opposed = (here: Float32Array, around: Float32Array): { readonly odds: Float32Array; readonly clear: number } => {
  const one = shares(here)
  const other = shares(around)
  const ratio = one.map((share, colour) => Math.log((share + RARE) / (other[colour]! + RARE)))
  let high = 2
  let low = -2
  for (let round = 0; round < 12; round++) {
    const middle = (high + low) / 2
    let above = 0
    let aboveSum = 0
    let below = 0
    let belowSum = 0
    for (let colour = 0; colour < COLOURS; colour++) {
      const weight = one[colour]! + other[colour]!
      if (ratio[colour]! > middle) {
        above += weight
        aboveSum += weight * ratio[colour]!
      } else {
        below += weight
        belowSum += weight * ratio[colour]!
      }
    }
    high = above > 0 ? aboveSum / above : high
    low = below > 0 ? belowSum / below : low
  }
  const middle = (high + low) / 2
  const clear = Math.max(0, Math.min(1, (high - low - 0.8) / 0.8))
  const slope = Math.max(0.35, (high - low) / 8)
  return {
    clear,
    odds: ratio.map((value) => clear * Math.max(-COLOUR, Math.min(COLOUR, (value - middle) / slope)))
  }
}

// A colour that is less common than this counts as this common.
const RARE = 0.001

// Counts as shares of the whole. Each colour lends some to the ones next to it, so
// that a few hundred pixels are enough to know a thing's colours.
const shares = (counts: Float32Array): Float32Array => {
  let lent = counts
  for (const step of [1, SHADES, SHADES * SHADES]) {
    const from = lent
    lent = from.map((count, colour) => {
      const shadeOf = Math.floor(colour / step) % SHADES
      const darker = shadeOf > 0 ? from[colour - step]! : count
      const lighter = shadeOf < SHADES - 1 ? from[colour + step]! : count
      return (darker + 2 * count + lighter) / 4
    })
  }
  const sum = Math.max(
    1,
    lent.reduce((total, count) => total + count, 0)
  )
  return lent.map((count) => count / sum)
}

// -----------------------------------------------------------------------------
// From what speaks for each patch to the part
// -----------------------------------------------------------------------------

/**
 * Takes and leaves patches so that as much as possible of the gain is kept, while
 * the line around what is taken costs as little as possible. On a tree of pieces
 * the best answer is found by going up once and down once: a piece goes the way of
 * the larger one it belongs to unless it gains more by leaving it than the line
 * around it costs.
 */
const settled = ({ count, parent, patches, price }: Pieces, gain: Gain): Taken => {
  const taken = new Float64Array(count)
  const left = new Float64Array(count)
  taken.set(gain)
  for (let piece = 0; piece < count - 1; piece++) {
    const above = parent[piece]!
    taken[above] = taken[above]! + Math.max(taken[piece]!, left[piece]! - price[piece]!)
    left[above] = left[above]! + Math.max(left[piece]!, taken[piece]! - price[piece]!)
  }
  const is = new Uint8Array(count)
  is[count - 1] = taken[count - 1]! > left[count - 1]! ? 1 : 0
  for (let piece = count - 2; piece >= 0; piece--) {
    const more = taken[piece]! - left[piece]!
    is[piece] = is[parent[piece]!] === 1 ? (more >= -price[piece]! ? 1 : 0) : more > price[piece]! ? 1 : 0
  }
  return is.subarray(0, patches)
}

/**
 * A hole that is small for the part around it belongs to it: a rivet in a strap, a
 * label on a bag, a glint on a bottle.
 */
const filled = ({ from, neighbour, patches, size }: Pieces, taken: Taken): Taken => {
  let most = 0
  for (let patch = 0; patch < patches; patch++) {
    most += taken[patch] === 1 ? HOLE * size[patch]! : 0
  }
  const whole = Uint8Array.from(taken)
  // Everything that is left out and reaches further than a hole may.
  const outside = new Uint8Array(patches)
  for (let start = 0; start < patches; start++) {
    if (taken[start] === 0) {
      continue
    }
    for (let side = from[start]!; side < from[start + 1]!; side++) {
      const first = neighbour[side]!
      if (whole[first] === 1 || outside[first] === 1) {
        continue
      }
      const hole = [first]
      whole[first] = 1
      let area = size[first]!
      let open = area > most
      for (let next = 0; next < hole.length && !open; next++) {
        for (let at = from[hole[next]!]!; at < from[hole[next]! + 1]! && !open; at++) {
          const beside = neighbour[at]!
          if (whole[beside] === 0) {
            hole.push(beside)
            whole[beside] = 1
            area += size[beside]!
          }
          open = area > most || outside[beside] === 1
        }
      }
      if (open) {
        for (const patch of hole) {
          whole[patch] = 0
          outside[patch] = 1
        }
      }
    }
  }
  return whole
}

const HOLE = 0.03

// The part as a matte, a little soft along its line, as an edge in a photo is.
const softened = (hard: Taken, width: number, height: number): Matte => {
  const data = new Uint8Array(width * height)
  for (let y = 0, at = 0; y < height; y++) {
    const above = y > 0 ? width : 0
    const below = y < height - 1 ? width : 0
    for (let x = 0; x < width; x++, at++) {
      const left = x > 0 ? 1 : 0
      const right = x < width - 1 ? 1 : 0
      const beside = hard[at - left]! + hard[at + right]! + hard[at - above]! + hard[at + below]!
      const corners =
        hard[at - above - left]! + hard[at - above + right]! + hard[at + below - left]! + hard[at + below + right]!
      data[at] = Math.round((255 * (4 * hard[at]! + 2 * beside + corners)) / 16)
    }
  }
  return { width, height, data }
}

// -----------------------------------------------------------------------------
// Lines drawn by hand
// -----------------------------------------------------------------------------

// The pixels of a rectangle, and how far each is from a line.
interface Band extends Region {
  readonly distance: Float32Array
}

const bandAlong = (
  points: Gesture["points"],
  reach: number,
  spacing: number,
  ground: { readonly width: number; readonly height: number }
): Band => {
  // A pointer reports far more places than it takes to know where it went.
  const line = [points[0]!]
  for (const [index, place] of points.entries()) {
    const last = line.at(-1)!
    if (index === points.length - 1 || Math.hypot(place[0] - last[0], place[1] - last[1]) >= spacing) {
      line.push(place)
    }
  }
  let left = Infinity
  let top = Infinity
  let right = 0
  let bottom = 0
  for (const [x, y] of line) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  const x = Math.max(0, Math.floor(left - reach))
  const y = Math.max(0, Math.floor(top - reach))
  const width = Math.max(0, Math.min(ground.width, Math.ceil(right + reach)) - x)
  const height = Math.max(0, Math.min(ground.height, Math.ceil(bottom + reach)) - y)
  const distance = new Float32Array(width * height).fill(Infinity)
  for (let index = 1; index < line.length; index++) {
    const [fromX, fromY] = line[index - 1]!
    const [toX, toY] = line[index]!
    const alongX = toX - fromX
    const alongY = toY - fromY
    const length = Math.max(1e-6, alongX * alongX + alongY * alongY)
    for (
      let row = Math.max(0, Math.floor(Math.min(fromY, toY) - reach) - y);
      row < Math.min(height, Math.ceil(Math.max(fromY, toY) + reach) - y);
      row++
    ) {
      for (
        let column = Math.max(0, Math.floor(Math.min(fromX, toX) - reach) - x);
        column < Math.min(width, Math.ceil(Math.max(fromX, toX) + reach) - x);
        column++
      ) {
        const awayX = column + x - fromX
        const awayY = row + y - fromY
        const share = Math.max(0, Math.min(1, (awayX * alongX + awayY * alongY) / length))
        const at = row * width + column
        distance[at] = Math.min(distance[at]!, (awayX - share * alongX) ** 2 + (awayY - share * alongY) ** 2)
      }
    }
  }
  return { x, y, width, height, distance: distance.map((square) => Math.sqrt(square)) }
}

const eachIn = (band: Band, width: number, use: (at: number, distance: number) => void): void => {
  for (let row = 0, place = 0; row < band.height; row++) {
    const start = (band.y + row) * width + band.x
    for (let column = 0; column < band.width; column++, place++) {
      use(start + column, band.distance[place]!)
    }
  }
}
