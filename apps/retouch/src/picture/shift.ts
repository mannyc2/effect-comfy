/**
 * The shift in colour that a model leaves on a whole picture, also where it was
 * told to change nothing, and how to take it off again.
 *
 * @since 0.0.0
 */
import { emptyFilm, type Film, reader, spread } from "./film.ts"
import type { Matte, Picture } from "./Picture.ts"

/**
 * The try with the model's colour shift taken off inside the part, so that its
 * colours meet the photo's at the edge.
 *
 * Just outside the part the photo and the try show the same thing, so the shift
 * can be measured there and spread inwards, which leaves no step at the edge. But a
 * model shifts each colour differently: what it did to the red leather around a white
 * lace would only make the lace pink. So the shift from close by counts for what has
 * the colour it was measured on, and everything else gets the usual shift of the
 * whole picture.
 *
 * @since 0.0.0
 * @category pictures
 */
export const evened = (photo: Picture, tried: Picture, matte: Matte): Picture => {
  const { height, width } = photo
  const usual = usualShift(photo, tried, matte)
  const near = reader(spread(measured(photo, tried, matte, usual)), width, height)
  const line = new Float32Array(width * DEPTH)
  const data = new Uint8ClampedArray(tried.data)
  for (let y = 0; y < height; y++) {
    near(y, 0, width, line)
    for (let x = 0, at = y * width; x < width; x++, at++) {
      if (matte.data[at] !== 0) {
        const from = x * DEPTH
        let apart = 0
        for (let channel = 0; channel < 3; channel++) {
          apart += (tried.data[at * 4 + channel]! - line[from + 3 + channel]!) ** 2
        }
        const alike = Math.exp(-apart / (2 * ALIKE * ALIKE))
        for (let channel = 0; channel < 3; channel++) {
          const { middle } = usual[channel]!
          data[at * 4 + channel] = tried.data[at * 4 + channel]! + middle + alike * (line[from + channel]! - middle)
        }
      }
    }
  }
  return { width, height, data }
}

// The shift in red, green and blue, and the colour in the try that it was measured on.
const DEPTH = 6

// How far apart two colours can be, in levels, and still be shifted alike.
const ALIKE = 24

// The shift outside the part, as the average of each cell.
const measured = (photo: Picture, tried: Picture, matte: Matte, shift: readonly [Usual, Usual, Usual]): Film => {
  const { height, width } = photo
  const cell = Math.max(2, Math.round(Math.max(width, height) / 512))
  const film = emptyFilm(Math.ceil(width / cell), Math.ceil(height / cell), DEPTH)
  const { columns, known, rows, values } = film
  const taken = new Uint8Array(columns * rows)
  const apart = [0, 0, 0]
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at++) {
      const to = Math.floor(y / cell) * columns + Math.floor(x / cell)
      if (matte.data[at] !== 0) {
        taken[to] = 1
        continue
      }
      // What strays further than the shift does is something the model redrew, a
      // shadow for instance, and must not colour the part.
      let usual = true
      for (let channel = 0; channel < 3; channel++) {
        apart[channel] = photo.data[at * 4 + channel]! - tried.data[at * 4 + channel]!
        usual &&= Math.abs(apart[channel]! - shift[channel]!.middle) <= shift[channel]!.reach
      }
      if (usual) {
        for (let channel = 0; channel < 3; channel++) {
          const k = to * DEPTH + channel
          values[k] = values[k]! + apart[channel]!
          values[k + 3] = values[k + 3]! + tried.data[at * 4 + channel]!
        }
        known[to] = known[to]! + 1
      }
    }
  }
  for (let to = 0; to < known.length; to++) {
    // Right at its edge the part's own colour has bled into the photo and into
    // the try, so a cell that touches the part says nothing about the shift.
    const count = touches(taken, columns, rows, to) ? 0 : known[to]!
    for (let k = to * DEPTH; k < (to + 1) * DEPTH; k++) {
      values[k] = count === 0 ? 0 : values[k]! / count
    }
    known[to] = Math.min(1, (2 * count) / (cell * cell))
  }
  return film
}

const touches = (taken: Uint8Array, columns: number, rows: number, cell: number): boolean => {
  const column = cell % columns
  const row = (cell - column) / columns
  for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y++) {
    for (let x = Math.max(0, column - 1); x <= Math.min(columns - 1, column + 1); x++) {
      if (taken[y * columns + x] === 1) {
        return true
      }
    }
  }
  return false
}

/**
 * The shift that a channel has in most places outside the part, and how far from it
 * still counts as that: a few times what half of the pixels stray.
 *
 * @since 0.0.0
 * @category models
 */
export interface Usual {
  readonly middle: number
  readonly reach: number
}

/**
 * The shift of the whole picture in red, green and blue: what has to be added to the
 * try to get the photo's colours outside the part.
 *
 * @since 0.0.0
 * @category measuring
 */
export const usualShift = (photo: Picture, tried: Picture, matte: Matte): readonly [Usual, Usual, Usual] => {
  const counts = new Uint32Array(3 * APART)
  let pixels = 0
  for (let at = 0; at < matte.data.length; at++) {
    if (matte.data[at] === 0) {
      pixels++
      for (let channel = 0; channel < 3; channel++) {
        const apart = photo.data[at * 4 + channel]! - tried.data[at * 4 + channel]!
        const to = channel * APART + 255 + apart
        counts[to] = counts[to]! + 1
      }
    }
  }
  const usual = (channel: number): Usual => {
    if (pixels === 0) {
      // All of the photo is the part, so nothing is left to compare with.
      return { middle: 0, reach: 8 }
    }
    const count = (apart: number): number => (Math.abs(apart) > 255 ? 0 : counts[channel * APART + 255 + apart]!)
    let middle = -255
    for (let seen = count(middle); seen < pixels / 2; seen += count(middle)) {
      middle++
    }
    let stray = 0
    for (let seen = count(middle); seen < pixels / 2; seen += count(middle - stray) + count(middle + stray)) {
      stray++
    }
    return { middle, reach: Math.max(8, 4 * stray) }
  }
  return [usual(0), usual(1), usual(2)]
}

// Two channels can be this many different steps apart, from -255 to 255.
const APART = 511
