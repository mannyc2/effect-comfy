/**
 * How a photo falls apart into pieces: patches of a few pixels that end where the
 * colour changes, and what they become when the weakest line between two pieces is
 * taken away again and again, until the whole photo is one piece.
 *
 * On the way up nearly everything a person can point at is a piece of its own at
 * some moment: a rivet, the strap it sits in, the bag.
 *
 * @since 0.0.0
 */
import { eachPlane, type Plane, type Planes, smoothed } from "./colour.ts"

/**
 * The patches and pieces of a photo. The numbers below `patches` are patches, the
 * ones after them pieces that were made of two others, and the last is the whole.
 *
 * @since 0.0.0
 * @category models
 */
export interface Pieces {
  readonly patches: number
  readonly count: number
  /** The patch of each pixel. */
  readonly patchAt: Int32Array
  /** The piece that each one became part of, or -1 for the whole. */
  readonly parent: Int32Array
  /** How many pixels each has. */
  readonly size: Int32Array
  /** The strongest line that was taken away inside each. */
  readonly inner: Float32Array
  /** How strong the line around each is, on average. */
  readonly outer: Float32Array
  /** Which share of the line around each is the edge of the photo. */
  readonly cropped: Float32Array
  /** What it costs to end the part along the line around each: the stronger the line, the less. */
  readonly price: Float32Array
  /** The neighbours of a patch are `neighbour[from[patch]]` up to, but not including, `neighbour[from[patch + 1]]`. */
  readonly from: Int32Array
  readonly neighbour: Int32Array
}

// A piece of fewer pixels than this is joined sooner than its lines say, so that
// specks and the narrow strips along a soft edge go before real things do.
const SPECK = 400

// The price of a pixel's length of line: full where nothing changes across it, half
// where the colour changes by HALF, in the units of `Planes`.
const FULL = 6
const HALF = 5

// Each round takes away lines this much stronger than the round before.
const STEP = 1.15

/**
 * Takes a photo apart into its pieces.
 *
 * @since 0.0.0
 * @category pieces
 */
export const piecesOf = (planes: Planes, width: number, height: number): Pieces => {
  const { patchAt, patches } = patchesOf(planes, width, height)
  const all = seamsBetween(planes, patchAt, patches, width, height)
  const parent = new Int32Array(2 * patches).fill(-1)
  const size = new Int32Array(2 * patches)
  const inner = new Float32Array(2 * patches)
  // What is around each piece, summed along its line.
  const around = emptySums(2 * patches)
  for (const patch of patchAt) {
    size[patch] = size[patch]! + 1
  }
  for (let seam = 0; seam < all.count; seam++) {
    addTo(around, all.one[seam]!, all, seam, 1)
    addTo(around, all.other[seam]!, all, seam, 1)
  }

  let count = patches
  const top = (piece: number): number => {
    let above = piece
    while (parent[above] !== -1) {
      above = parent[above]!
    }
    return above
  }
  const join = (one: number, other: number, line: number): void => {
    parent[one] = count
    parent[other] = count
    size[count] = size[one]! + size[other]!
    inner[count] = Math.max(line, inner[one]!, inner[other]!)
    count++
  }
  let seams = all
  for (let level = 1; seams.count > 0; level *= STEP) {
    const { line, weakest } = weakestSeams(seams, size, count)
    for (let seam = 0; seam < seams.count; seam++) {
      for (const piece of [seams.one[seam]!, seams.other[seam]!]) {
        if (weakest[piece] === seam && line[seam]! <= level) {
          const one = top(seams.one[seam]!)
          const other = top(seams.other[seam]!)
          if (one !== other) {
            join(one, other, line[seam]!)
          }
        }
      }
    }
    // A line between two pieces that are one now is around neither of them any more,
    // nor around what they become. The others are gathered again.
    const next = emptySeams(seams.count)
    for (let seam = 0; seam < seams.count; seam++) {
      const shared = meeting(parent, seams.one[seam]!, seams.other[seam]!)
      if (shared === -1) {
        addTo(next, next.place(top(seams.one[seam]!), top(seams.other[seam]!)), seams, seam, 1)
      } else {
        addTo(around, shared, seams, seam, -2)
      }
    }
    seams = next
  }

  const cropped = croppedLengths(patchAt, width, height, 2 * patches)
  const outer = new Float32Array(count)
  const price = new Float32Array(count)
  for (let piece = 0; piece < count; piece++) {
    if (parent[piece] !== -1) {
      addTo(around, parent[piece]!, around, piece, 1)
      cropped[parent[piece]!] = cropped[parent[piece]!]! + cropped[piece]!
    }
    outer[piece] = around.strength[piece]! / Math.max(1, around.length[piece]!)
    price[piece] = around.price[piece]!
    cropped[piece] = cropped[piece]! / Math.max(1, cropped[piece]! + around.length[piece]!)
  }
  return { patches, count, patchAt, parent, size, inner, outer, cropped, price, ...neighboursOf(all, patches) }
}

// The piece in which two pieces meet, or -1 as long as they have not. A piece has a
// higher number than what it was made of, so the lower of the two climbs.
const meeting = (parent: Int32Array, one: number, other: number): number => {
  let low = Math.min(one, other)
  let high = Math.max(one, other)
  while (low !== high) {
    const above = parent[low]!
    if (above === -1) {
      return -1
    }
    low = Math.min(above, high)
    high = Math.max(above, high)
  }
  return low
}

// The seam of each piece across which the least changes, and how strong each is.
const weakestSeams = (
  seams: Seams,
  size: Int32Array,
  count: number
): { readonly line: Float32Array; readonly weakest: Int32Array } => {
  const line = new Float32Array(seams.count)
  const weakest = new Int32Array(count).fill(-1)
  for (let seam = 0; seam < seams.count; seam++) {
    const one = seams.one[seam]!
    const other = seams.other[seam]!
    const speck = Math.min(SPECK, size[one]!, size[other]!) / SPECK
    line[seam] = (seams.strength[seam]! / seams.length[seam]!) * speck ** 0.25
    if (weakest[one] === -1 || line[seam]! < line[weakest[one]!]!) {
      weakest[one] = seam
    }
    if (weakest[other] === -1 || line[seam]! < line[weakest[other]!]!) {
      weakest[other] = seam
    }
  }
  return { line, weakest }
}

// Sums along a line: its length in pixels, how much changes across it, and what it
// costs to end the part there.
interface Sums {
  readonly length: Float64Array
  readonly strength: Float64Array
  readonly price: Float64Array
}

const emptySums = (count: number): Sums => ({
  length: new Float64Array(count),
  strength: new Float64Array(count),
  price: new Float64Array(count)
})

const addTo = (sums: Sums, to: number, from: Sums, at: number, times: number): void => {
  sums.length[to] = sums.length[to]! + times * from.length[at]!
  sums.strength[to] = sums.strength[to]! + times * from.strength[at]!
  sums.price[to] = sums.price[to]! + times * from.price[at]!
}

// The lines between neighbouring pieces, one for each pair.
interface Seams extends Sums {
  readonly one: Int32Array
  readonly other: Int32Array
  readonly count: number
  /** The place of the seam between two pieces, which it adds when there is none yet. */
  readonly place: (one: number, other: number) => number
}

const emptySeams = (most: number): Seams => {
  const one = new Int32Array(most)
  const other = new Int32Array(most)
  // An open hash table: where a pair is not in its own slot, it is in one of the next.
  const slots = new Int32Array(2 ** Math.ceil(Math.log2(2 * most + 1))).fill(-1)
  const seams = {
    ...emptySums(most),
    one,
    other,
    count: 0,
    place: (first: number, second: number): number => {
      const low = Math.min(first, second)
      const high = Math.max(first, second)
      let slot = (Math.imul(low, 73_856_093) ^ Math.imul(high, 19_349_663)) & (slots.length - 1)
      while (slots[slot] !== -1) {
        const seam = slots[slot]!
        if (one[seam] === low && other[seam] === high) {
          return seam
        }
        slot = (slot + 1) & (slots.length - 1)
      }
      slots[slot] = seams.count
      one[seams.count] = low
      other[seams.count] = high
      return seams.count++
    }
  }
  return seams
}

// Every pixel goes with the neighbour where the colour changes least, and so do
// that one's own steps from there: the patches are the valleys, and they end on the
// ridges, which is exactly where the edges are.
const patchesOf = (
  planes: Planes,
  width: number,
  height: number
): { readonly patchAt: Int32Array; readonly patches: number } => {
  const steep = steepness(planes, width, height)
  const down = Int32Array.from(steep, (_, at) => at)
  const bottom = (pixel: number): number => {
    let at = pixel
    while (down[at] !== at) {
      down[at] = down[down[at]!]!
      at = down[at]!
    }
    return at
  }
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at++) {
      let lowest = at
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let next = row * width + Math.max(0, x - 1); next <= row * width + Math.min(width - 1, x + 1); next++) {
          if (steep[next]! < steep[lowest]!) {
            lowest = next
          }
        }
      }
      if (lowest !== at) {
        down[bottom(at)] = bottom(lowest)
        continue
      }
      // Where nothing changes at all, a whole wall would be one patch. It is cut
      // into tiles, so that a gesture can take some of it.
      if (x % TILE > 0 && steep[at - 1] === steep[at]) {
        down[bottom(at)] = bottom(at - 1)
      }
      if (y % TILE > 0 && steep[at - width] === steep[at]) {
        down[bottom(at)] = bottom(at - width)
      }
    }
  }
  const patchAt = new Int32Array(down.length)
  const number = new Int32Array(down.length).fill(-1)
  let patches = 0
  for (let at = 0; at < down.length; at++) {
    const valley = bottom(at)
    if (number[valley] === -1) {
      number[valley] = patches++
    }
    patchAt[at] = number[valley]!
  }
  return { patchAt, patches }
}

const TILE = 16

// How fast the colour changes at each pixel.
const steepness = (planes: Planes, width: number, height: number): Plane => {
  const steep = new Float32Array(width * height)
  for (const plane of planes) {
    const smooth = smoothed(plane, width, height)
    for (let y = 0, at = 0; y < height; y++) {
      const above = Math.max(0, y - 1) * width
      const below = Math.min(height - 1, y + 1) * width
      const row = y * width
      for (let x = 0; x < width; x++, at++) {
        const across = smooth[row + Math.min(width - 1, x + 1)]! - smooth[row + Math.max(0, x - 1)]!
        const along = smooth[below + x]! - smooth[above + x]!
        steep[at] = steep[at]! + across * across + along * along
      }
    }
  }
  return steep
}

// The lines between the patches. How much changes across one is measured twice: from
// a pixel before it to one behind it, and further apart in a picture a quarter the
// size, which also sees the wide soft edge of a thing that is out of focus. The
// changes are summed with their direction, so that a line through mere texture,
// brighter now on this side and now on that, comes out weak.
const seamsBetween = (planes: Planes, patchAt: Int32Array, patches: number, width: number, height: number): Seams => {
  // Lines on a plane: there are never more than three for each patch.
  const seams = emptySeams(3 * patches)
  const change = new Float32Array(3 * patches * 6)
  const close = eachPlane(planes, (plane) => smoothed(smoothed(plane, width, height), width, height, true))
  const columns = Math.ceil(width / 4)
  const rows = Math.ceil(height / 4)
  const wide = eachPlane(planes, (plane) => quarter(plane, width, columns, rows))
  const measure = (along: "across" | "down"): void => {
    const step = along === "across" ? 1 : width
    const last = (along === "across" ? width : height) - 1
    const wideStep = along === "across" ? 1 : columns
    const wideLast = (along === "across" ? columns : rows) - 1
    for (let y = 0, at = 0; y < height; y++) {
      for (let x = 0; x < width; x++, at++) {
        const place = along === "across" ? x : y
        if (place === last || patchAt[at] === patchAt[at + step]) {
          continue
        }
        const one = patchAt[at]!
        const other = patchAt[at + step]!
        const seam = seams.place(one, other)
        const way = one < other ? 1 : -1
        const before = at - Math.min(1, place) * step
        const after = at + Math.min(2, last - place) * step
        const cell = (y >> 2) * columns + (x >> 2)
        const wideBefore = cell - Math.min(2, place >> 2) * wideStep
        const wideAfter = cell + Math.min(2, wideLast - (place >> 2)) * wideStep
        seams.length[seam] = seams.length[seam]! + 1
        for (let plane = 0; plane < 3; plane++) {
          const to = seam * 6 + plane
          change[to] = change[to]! + way * (close[plane]![after]! - close[plane]![before]!)
          change[to + 3] = change[to + 3]! + way * (wide[plane]![wideAfter]! - wide[plane]![wideBefore]!)
        }
      }
    }
  }
  measure("across")
  measure("down")
  for (let seam = 0; seam < seams.count; seam++) {
    const total = (first: number): number =>
      Math.hypot(change[seam * 6 + first]!, change[seam * 6 + first + 1]!, change[seam * 6 + first + 2]!)
    const length = seams.length[seam]!
    const strength = Math.max(total(0), WIDE * total(3))
    seams.strength[seam] = strength
    seams.price[seam] = (FULL * length) / (1 + (strength / length / HALF) ** 2)
  }
  return seams
}

// A soft edge counts a little less than a sharp one: a shadow is one too.
const WIDE = 0.8

// A plane at a quarter of its width and height, smoothed.
const quarter = (plane: Plane, width: number, columns: number, rows: number): Plane => {
  const sum = new Float32Array(columns * rows)
  const count = new Float32Array(columns * rows)
  for (let at = 0; at < plane.length; at++) {
    const x = at % width
    const cell = (((at - x) / width) >> 2) * columns + (x >> 2)
    sum[cell] = sum[cell]! + plane[at]!
    count[cell] = count[cell]! + 1
  }
  return smoothed(
    sum.map((value, cell) => value / count[cell]!),
    columns,
    rows,
    true
  )
}

// How much of the edge of the photo each patch lies on.
const croppedLengths = (patchAt: Int32Array, width: number, height: number, count: number): Float32Array => {
  const cropped = new Float32Array(count)
  for (let x = 0; x < width; x++) {
    for (const at of [x, (height - 1) * width + x]) {
      cropped[patchAt[at]!] = cropped[patchAt[at]!]! + 1
    }
  }
  for (let y = 0; y < height; y++) {
    for (const at of [y * width, y * width + width - 1]) {
      cropped[patchAt[at]!] = cropped[patchAt[at]!]! + 1
    }
  }
  return cropped
}

const neighboursOf = (seams: Seams, patches: number): Pick<Pieces, "from" | "neighbour"> => {
  const from = new Int32Array(patches + 1)
  for (let seam = 0; seam < seams.count; seam++) {
    from[seams.one[seam]! + 1] = from[seams.one[seam]! + 1]! + 1
    from[seams.other[seam]! + 1] = from[seams.other[seam]! + 1]! + 1
  }
  for (let patch = 0; patch < patches; patch++) {
    from[patch + 1] = from[patch + 1]! + from[patch]!
  }
  const next = Int32Array.from(from)
  const neighbour = new Int32Array(2 * seams.count)
  for (let seam = 0; seam < seams.count; seam++) {
    const one = seams.one[seam]!
    const other = seams.other[seam]!
    neighbour[next[one]!] = other
    neighbour[next[other]!] = one
    next[one] = next[one]! + 1
    next[other] = next[other]! + 1
  }
  return { from, neighbour }
}
