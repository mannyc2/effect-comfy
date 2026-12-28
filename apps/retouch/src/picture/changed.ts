/**
 * The part as a try really changed it.
 *
 * @since 0.0.0
 */
import { extreme, type Plane, smoothed } from "./colour.ts"
import type { Matte, Picture, Region } from "./Picture.ts"
import { bounds, cut, cutMatte } from "./region.ts"
import { type Usual, usualShift } from "./shift.ts"

/**
 * The matte with what the try left alone taken out, and with what it changed along with
 * the part right beside it taken in.
 *
 * However carefully a part is pointed at, its outline is a guess: some leather between
 * two laces is in it, and the shaded side of a strap is not. The try knows better, since
 * the model was given some room around the part and painted what belongs to it. What is
 * the same in both pictures is better left as the photo has it. What changed outside the
 * matte, touches it, and ends within a short distance is a rest of the part. A change
 * that goes on further, such as another lace, is for a person to decide about, and
 * `elsewhere` finds it.
 *
 * @since 0.0.0
 * @category pictures
 */
export const changed = (photo: Picture, tried: Picture, matte: Matte): Matte => {
  const reach = Math.max(12, Math.round(Math.max(photo.width, photo.height) * REACH))
  const data = new Uint8Array(matte.data.length)
  const part = bounds(matte)
  if (part === undefined) {
    return { ...matte, data }
  }
  // All of this happens around the part, so the rest of the picture isn't looked at.
  const x = Math.max(0, part.x - 2 * reach)
  const y = Math.max(0, part.y - 2 * reach)
  const width = Math.min(photo.width, part.x + part.width + 2 * reach) - x
  const height = Math.min(photo.height, part.y + part.height + 2 * reach) - y
  const region = { x, y, width, height }
  const close = cutMatte(matte, region)
  const apart = difference(cut(photo, region), cut(tried, region), usualShift(photo, tried, matte))
  const away = distances(close.data, width, height)
  const same = Math.max(LEAST, usually(apart, away, reach))
  // What changed together with everything around it. A speck of noise didn't, and neither
  // did the pixels just outside the part's edge, into which its change is smoothed.
  const well = extreme(apart, width, height, AROUND, "least")
  const kept = extreme(well, width, height, AROUND + 2, "most")
  const isle = islesIn(kept, same, close)
  const rest = restOf({ apart, well, away, reach, same }, close)
  for (let at = 0; at < apart.length; at++) {
    const own = (close.data[at]! / 255) * (isle[at] === 1 ? 1 : ramp(kept[at]!, 0.7 * same, 1.4 * same))
    const more = rest[at]! * (1 - ramp(away[at]!, 0.6 * reach, reach))
    data[(y + Math.floor(at / width)) * photo.width + x + (at % width)] = Math.round(255 * Math.max(own, more))
  }
  return { ...matte, data }
}

/**
 * The matte with one more place taken in that the model redrew outside the part, such as
 * the part's shadow or a second lace. The place is one of those that `elsewhere` finds,
 * and only what really changed there is taken, in its own shape.
 *
 * @since 0.0.0
 * @category pictures
 */
export const withPlace = (photo: Picture, tried: Picture, matte: Matte, place: Region): Matte => {
  const room = Math.max(12, Math.round(Math.max(photo.width, photo.height) * ROOM))
  const x = Math.max(0, place.x - room)
  const y = Math.max(0, place.y - room)
  const width = Math.min(photo.width, place.x + place.width + room) - x
  const height = Math.min(photo.height, place.y + place.height + room) - y
  const region = { x, y, width, height }
  const apart = difference(cut(photo, region), cut(tried, region), usualShift(photo, tried, matte))
  const well = extreme(apart, width, height, AROUND, "least")
  const share = covered(
    apart.map((value, at) => (well[at]! >= LEAST ? value : 0)),
    apart,
    { width, height }
  )
  const data = new Uint8Array(matte.data)
  for (let at = 0; at < apart.length; at++) {
    const column = at % width
    const row = (at - column) / width
    // Something else that changed may lie right beside the place, so it ends softly.
    const outside = Math.max(room - column, room - row, column - (width - room), row - (height - room), 0)
    // So does a shadow, which has no edge of its own.
    const soft = ramp(apart[at]!, LEAST / 2, LEAST) * (1 - ramp(outside, 0, room))
    const to = (y + row) * photo.width + x + column
    data[to] = Math.max(data[to]!, Math.round(255 * share[at]! * soft))
  }
  return { ...matte, data }
}

// Small spots in the middle of what changed that seem to have stayed. A shadow is so dark that another colour
// hardly shows in it, and leaving such a spot out shows as a hole. What the try left alone reaches out of the
// part, or is larger.
const islesIn = (kept: Plane, same: number, { data, height, width }: Matte): Uint8Array => {
  const isle = new Uint8Array(kept.length)
  const seen = new Uint8Array(kept.length)
  const most = ISLE * data.reduce((sum, share) => sum + (share >= 128 ? 1 : 0), 0)
  for (let first = 0; first < kept.length; first++) {
    if (seen[first] === 1 || data[first]! < 128 || kept[first]! >= 1.4 * same) {
      continue
    }
    seen[first] = 1
    const pixels = [first]
    let isOpen = false
    for (const at of pixels) {
      const x = at % width
      for (const [other, isBeside] of [
        [at - 1, x > 0],
        [at + 1, x < width - 1],
        [at - width, at >= width],
        [at + width, at < width * (height - 1)]
      ] as const) {
        if (isBeside && data[other]! < 128) {
          isOpen = true
        } else if (isBeside && seen[other] === 0 && kept[other]! < 1.4 * same) {
          seen[other] = 1
          pixels.push(other)
        }
      }
    }
    if (!isOpen && pixels.length <= most) {
      for (const at of pixels) {
        isle[at] = 1
      }
    }
  }
  return isle
}

// How large such a spot can be, as a share of the part.
const ISLE = 0.01

// How much around a place is looked at too, as a share of the picture's longer side:
// places are found in a small copy, so their bounds are a few pixels off.
const ROOM = 0.01

// How many pixels around one have to have changed with it.
const AROUND = 3

// How far a rest of the part can reach, as a share of the picture's longer side, though
// never less than twelve pixels.
const REACH = 0.025

// A rest that goes on can't be told from its size, but by how much of it lies at the end
// of that distance: a lace keeps its width all the way, and a strap's side has at most a
// few hairs that get so far.
const FAR = 0.06

// A difference below this, in levels, is none, however exactly the model redraws the rest.
const LEAST = 6

// From 0 at `low` to 1 at `high`, without a corner at either.
const ramp = (value: number, low: number, high: number): number => {
  const share = Math.min(1, Math.max(0, (value - low) / (high - low)))
  return share * share * (3 - 2 * share)
}

// How far the try is from the photo around each pixel, for each channel. The two are
// smoothed before they are compared, not after, since grain that is only another grain
// comes to nothing that way.
const difference = (photo: Picture, tried: Picture, shift: readonly [Usual, Usual, Usual]): Plane => {
  const { height, width } = photo
  const squares = new Float32Array(width * height)
  for (let channel = 0; channel < 3; channel++) {
    const plane = new Float32Array(width * height)
    for (let at = 0; at < plane.length; at++) {
      plane[at] = tried.data[at * 4 + channel]! + shift[channel]!.middle - photo.data[at * 4 + channel]!
    }
    const calm = smoothed(smoothed(plane, width, height, true), width, height, true)
    for (let at = 0; at < plane.length; at++) {
      squares[at] = squares[at]! + calm[at]! ** 2 / 3
    }
  }
  return squares.map((square) => Math.sqrt(square))
}

// What the difference stays below where nothing changed: how exactly this model draws
// again what it should leave alone. It is taken from the middle one of all differences
// that are not close to the part, so it holds even when much else changed as well.
const usually = (apart: Plane, away: Float32Array, reach: number): number => {
  const counts = new Uint32Array(256 * FINER)
  let pixels = 0
  for (let at = 0; at < apart.length; at++) {
    if (away[at]! > reach) {
      const step = Math.min(counts.length - 1, Math.floor(apart[at]! * FINER))
      counts[step] = counts[step]! + 1
      pixels++
    }
  }
  let step = 0
  for (let seen = counts[0]!; seen < pixels / 2; seen += counts[step]!) {
    step++
  }
  return (3 * step) / FINER
}

// Differences are counted in steps of a level divided by this.
const FINER = 8

interface Change {
  readonly apart: Plane
  readonly well: Plane
  readonly away: Float32Array
  readonly reach: number
  readonly same: number
}

// How much of each pixel belongs to a rest of the part.
const restOf = ({ apart, away, reach, same, well }: Change, { data, height, width }: Matte): Plane => {
  const seen = new Uint8Array(apart.length)
  const taken = new Float32Array(apart.length)
  for (let first = 0; first < apart.length; first++) {
    if (seen[first] === 1 || data[first] === 255 || away[first]! > 2 || well[first]! < same) {
      continue
    }
    seen[first] = 1
    const pixels = [first]
    let far = 0
    for (const at of pixels) {
      far += away[at]! > 0.8 * reach ? 1 : 0
      const x = at % width
      const y = (at - x) / width
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let column = Math.max(0, x - 1); column <= Math.min(width - 1, x + 1); column++) {
          const other = row * width + column
          if (seen[other] === 0 && data[other]! < 255 && well[other]! >= same && away[other]! <= reach) {
            seen[other] = 1
            pixels.push(other)
          }
        }
      }
    }
    if (far <= FAR * pixels.length) {
      for (const at of pixels) {
        taken[at] = apart[at]!
      }
    }
  }
  return covered(taken, apart, { width, height })
}

// How much of each pixel belongs to what changed, from the change of the pixels well
// inside it, which is 0 for all others. Its edge is where half of that change is left.
const covered = (
  inside: Plane,
  apart: Plane,
  { height, width }: { readonly width: number; readonly height: number }
): Plane => {
  const level = extreme(inside, width, height, AROUND + 1, "most")
  return apart.map((value, at) =>
    inside[at]! > 0 ? 1 : level[at]! > 0 ? Math.min(1, Math.max(0, (value / level[at]! - 0.2) / 0.6)) : 0
  )
}

// How many steps each pixel is away from the part, going to the next pixel on each side.
const distances = (data: Uint8Array, width: number, height: number): Float32Array => {
  const away = new Float32Array(data.length)
  for (let at = 0; at < away.length; at++) {
    const x = at % width
    away[at] =
      data[at]! >= 128 ? 0 : 1 + Math.min(x === 0 ? Infinity : away[at - 1]!, at < width ? Infinity : away[at - width]!)
  }
  for (let at = away.length - 1; at >= 0; at--) {
    const x = at % width
    away[at] = Math.min(
      away[at]!,
      1 +
        Math.min(x === width - 1 ? Infinity : away[at + 1]!, at >= width * (height - 1) ? Infinity : away[at + width]!)
    )
  }
  return away
}
