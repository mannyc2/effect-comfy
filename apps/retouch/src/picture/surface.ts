/**
 * The photo's own surface in the colours of a try.
 *
 * A model draws the part anew: the leather gets another grain, and a stitch moves by
 * a pixel. When only the colour was to change, the try is asked for colours alone.
 * Around each place it is worked out how the try's colours follow from the photo's
 * there ("tan became black, and what was a bit lighter is still a bit lighter"), and
 * that is done to the photo's own pixels.
 *
 * @since 0.0.0
 */
import { emptyFilm, type Film, reader, spread } from "./film.ts"
import type { Matte, Picture } from "./Picture.ts"

/**
 * The photo with the part in the colours of the try. Where the matte is 0 every byte
 * is the photo's own.
 *
 * At the part's edge a pixel shows some of the part and some of what is behind it, so
 * only the matte's share of the change is made to it. That leaves neither a rim of the
 * old colour nor one of the new.
 *
 * @since 0.0.0
 * @category pictures
 */
export const recoloured = (photo: Picture, tried: Picture, matte: Matte): Picture => {
  const { height, width } = photo
  const change = reader(spread(changes(photo, tried, matte)), width, height)
  const line = new Float32Array(width * DEPTH)
  const data = new Uint8ClampedArray(photo.data)
  for (let y = 0; y < height; y++) {
    const row = matte.data.subarray(y * width, (y + 1) * width)
    let start = 0
    let end = width
    while (start < end && row[start] === 0) {
      start++
    }
    while (end > start && row[end - 1] === 0) {
      end--
    }
    change(y, start, end, line)
    for (let x = start; x < end; x++) {
      const share = row[x]! / 255
      // How far the pixel's own colour can be trusted to be the part's.
      const own = share ** 4
      const at = (y * width + x) * 4
      const red = photo.data[at]!
      const green = photo.data[at + 1]!
      const blue = photo.data[at + 2]!
      for (let channel = 0, k = x * DEPTH; channel < 3; channel++, k += 5) {
        const exact = line[k]! * red + line[k + 1]! * green + line[k + 2]! * blue + line[k + 3]!
        data[at + channel] = photo.data[at + channel]! + share * (own * exact + (1 - own) * line[k + 4]!)
      }
    }
  }
  return { width, height, data }
}

// What is known of each cell for each channel: how much the change grows with the
// photo's red, green and blue, what is added to that, and the change of the average.
const DEPTH = 15

// Cells of the longer side, though never smaller than four pixels: the photo's grain has
// to be averaged away in a cell, since the try has none that could be compared with it.
const CELLS = 512

// How many cells to each side are looked at to see how the colours follow.
const REACH = 3

// How much photo and try must vary together, in levels squared, before that counts
// for more than what is usual for a surface.
const TRUST = 60

// What shines on a surface does not depend on its colour, so dark things keep more
// contrast than their lightness says. In levels.
const SHINE = 28

// The least and most that the photo's contrast is changed by.
const LEAST = 0.3
const MOST = 1.7

// How much red, green and blue count for lightness.
const LIGHT = [0.3, 0.59, 0.11] as const

// The weight of a cell, its mean colours in photo and try, the six products of the
// photo's colours with each other, and the nine of the try's with the photo's.
const SUMS = 22
const PHOTO = 1
const TRIED = 4
const SQUARES = 7
const PRODUCTS = 13

const changes = (photo: Picture, tried: Picture, matte: Matte): Film => {
  const { height, width } = photo
  const cell = Math.max(4, Math.round(Math.max(width, height) / CELLS))
  const columns = Math.ceil(width / cell)
  const rows = Math.ceil(height / cell)
  const cells = new Float32Array(columns * rows * SUMS)
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at++) {
      if (matte.data[at]! > 0) {
        const to = (Math.floor(y / cell) * columns + Math.floor(x / cell)) * SUMS
        const weight = (matte.data[at]! / 255) ** 4
        cells[to] = cells[to]! + weight
        for (let channel = 0; channel < 3; channel++) {
          cells[to + PHOTO + channel] = cells[to + PHOTO + channel]! + weight * photo.data[at * 4 + channel]!
          cells[to + TRIED + channel] = cells[to + TRIED + channel]! + weight * tried.data[at * 4 + channel]!
        }
      }
    }
  }
  for (let to = 0; to < cells.length; to += SUMS) {
    if (cells[to]! > 0) {
      multiply(cells.subarray(to, to + SUMS))
    }
  }
  const sums = summed(cells, columns, rows, SUMS, REACH)
  const film = emptyFilm(columns, rows, DEPTH)
  const left = new Float32Array(columns * rows * 4)
  for (let at = 0; at < columns * rows; at++) {
    if (sums[at * SUMS]! > 1) {
      const rule = film.values.subarray(at * DEPTH, (at + 1) * DEPTH)
      film.known[at] = Math.min(1, sums[at * SUMS]! / (cell * cell))
      follow(sums.subarray(at * SUMS, (at + 1) * SUMS), rule)
      remain(cells.subarray(at * SUMS, (at + 1) * SUMS), rule, left.subarray(at * 4, (at + 1) * 4))
    }
  }
  // What the rule for a cell doesn't explain, such as a light that only the try shows,
  // is added as it is.
  const added = summed(left, columns, rows, 4, 1)
  for (let at = 0; at < columns * rows; at++) {
    if (added[at * 4]! > 1) {
      for (let channel = 0; channel < 3; channel++) {
        const to = at * DEPTH + channel * 5 + 3
        film.values[to] = film.values[to]! + added[at * 4 + 1 + channel]! / added[at * 4]!
      }
    }
  }
  return film
}

// Works out the products of a cell's mean colours, times its weight.
const multiply = (cell: Float32Array): void => {
  let square = SQUARES
  for (let one = 0; one < 3; one++) {
    for (let other = 0; other < 3; other++) {
      const mean = cell[PHOTO + other]! / cell[0]!
      cell[PRODUCTS + one * 3 + other] = cell[TRIED + one]! * mean
      if (other >= one) {
        cell[square] = cell[PHOTO + one]! * mean
        square++
      }
    }
  }
}

// Finds how the change follows from the photo's colour: the rule that fits what is
// seen around the cell best, and that is the usual one for a surface where little is
// seen: its contrast changes with its lightness.
const follow = (sums: Float32Array, rule: Float32Array): void => {
  const weight = sums[0]!
  const mean = (at: number): number => sums[at]! / weight
  const [red, green, blue] = [mean(PHOTO), mean(PHOTO + 1), mean(PHOTO + 2)]
  const lightness = LIGHT[0] * red + LIGHT[1] * green + LIGHT[2] * blue
  // How the photo's own colours vary together, and the inverse of that.
  const rr = mean(SQUARES) - red * red + TRUST
  const rg = mean(SQUARES + 1) - red * green
  const rb = mean(SQUARES + 2) - red * blue
  const gg = mean(SQUARES + 3) - green * green + TRUST
  const gb = mean(SQUARES + 4) - green * blue
  const bb = mean(SQUARES + 5) - blue * blue + TRUST
  const [forRR, forRG, forRB] = [gg * bb - gb * gb, rb * gb - rg * bb, rg * gb - rb * gg]
  const [forGG, forGB, forBB] = [rr * bb - rb * rb, rg * rb - rr * gb, rr * gg - rg * rg]
  const whole = rr * forRR + rg * forRG + rb * forRB
  for (let channel = 0; channel < 3; channel++) {
    const colour = mean(TRIED + channel)
    const usual = Math.min(MOST, Math.max(LEAST, (colour + SHINE) / (lightness + SHINE)))
    // How the try's colour varies with each of the photo's.
    const withRed = mean(PRODUCTS + channel * 3) - colour * red + TRUST * usual * LIGHT[0]
    const withGreen = mean(PRODUCTS + channel * 3 + 1) - colour * green + TRUST * usual * LIGHT[1]
    const withBlue = mean(PRODUCTS + channel * 3 + 2) - colour * blue + TRUST * usual * LIGHT[2]
    const byRed = (withRed * forRR + withGreen * forRG + withBlue * forRB) / whole
    const byGreen = (withRed * forRG + withGreen * forGG + withBlue * forGB) / whole
    const byBlue = (withRed * forRB + withGreen * forGB + withBlue * forBB) / whole
    // Together they say how a grey grain changes, and more than that would be noise.
    const contrast = Math.abs(byRed + byGreen + byBlue)
    const kept = contrast > MOST ? MOST / contrast : 1
    const to = channel * 5
    rule[to] = kept * byRed - (channel === 0 ? 1 : 0)
    rule[to + 1] = kept * byGreen - (channel === 1 ? 1 : 0)
    rule[to + 2] = kept * byBlue - (channel === 2 ? 1 : 0)
    rule[to + 3] = colour - kept * (byRed * red + byGreen * green + byBlue * blue)
    rule[to + 4] = colour - mean(PHOTO + channel)
  }
}

// What the try shows in a cell beyond what the rule gives, times the cell's weight.
const remain = (cell: Float32Array, rule: Float32Array, left: Float32Array): void => {
  left[0] = cell[0]!
  for (let channel = 0; channel < 3; channel++) {
    const k = channel * 5
    const given =
      rule[k]! * cell[PHOTO]! +
      rule[k + 1]! * cell[PHOTO + 1]! +
      rule[k + 2]! * cell[PHOTO + 2]! +
      rule[k + 3]! * cell[0]!
    left[1 + channel] = cell[TRIED + channel]! - cell[PHOTO + channel]! - given
  }
}

// For each cell the sums over the square of cells around it, `reach` to each side.
const summed = (from: Float32Array, columns: number, rows: number, depth: number, reach: number): Float32Array => {
  const along = (source: Float32Array, lines: number, line: number, length: number, step: number): Float32Array => {
    const to = new Float32Array(source.length)
    const sums = new Float64Array(depth)
    for (let n = 0; n < lines; n++) {
      sums.fill(0)
      for (let at = -reach; at < length; at++) {
        const comes = at + reach < length ? (n * line + (at + reach) * step) * depth : -1
        const goes = at - reach > 0 ? (n * line + (at - reach - 1) * step) * depth : -1
        for (let k = 0; k < depth; k++) {
          sums[k] = sums[k]! + (comes === -1 ? 0 : source[comes + k]!) - (goes === -1 ? 0 : source[goes + k]!)
          if (at >= 0) {
            to[(n * line + at * step) * depth + k] = sums[k]!
          }
        }
      }
    }
    return to
  }
  return along(along(from, rows, columns, columns, 1), columns, 1, rows, columns)
}
