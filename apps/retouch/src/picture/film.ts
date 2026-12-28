/**
 * Things that change slowly over a picture, such as a shift in colour, kept as a few
 * numbers for each square cell of it.
 *
 * @since 0.0.0
 */

/**
 * `depth` numbers for each cell, row by row, and how well they are known there, from 0
 * to 1.
 *
 * @since 0.0.0
 * @category models
 */
export interface Film {
  readonly columns: number
  readonly rows: number
  readonly depth: number
  readonly values: Float32Array
  readonly known: Float32Array
}

/**
 * A film of which nothing is known yet.
 *
 * @since 0.0.0
 * @category films
 */
export const emptyFilm = (columns: number, rows: number, depth: number): Film => ({
  columns,
  rows,
  depth,
  values: new Float32Array(columns * rows * depth),
  known: new Float32Array(columns * rows)
})

/**
 * Fills the cells of which little is known from the ones around them, the way a soap
 * film spans a wire: close to known cells it follows every turn, and further away only
 * the wide changes remain. It halves the film until one cell is left, then fills each
 * size from the next smaller one.
 *
 * @since 0.0.0
 * @category films
 */
export const spread = (film: Film): Film => {
  const { columns, depth, known, rows, values } = film
  if (columns * rows === 1) {
    return film
  }
  const half = emptyFilm((columns + 1) >> 1, (rows + 1) >> 1, depth)
  for (let y = 0, at = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++, at++) {
      const to = (y >> 1) * half.columns + (x >> 1)
      half.known[to] = half.known[to]! + known[at]!
      for (let k = 0; k < depth; k++) {
        half.values[to * depth + k] = half.values[to * depth + k]! + known[at]! * values[at * depth + k]!
      }
    }
  }
  for (let to = 0; to < half.known.length; to++) {
    const sum = half.known[to]!
    for (let k = 0; k < depth; k++) {
      half.values[to * depth + k] = sum === 0 ? 0 : half.values[to * depth + k]! / sum
    }
    half.known[to] = Math.min(1, sum)
  }
  const wide = reader(spread(half), columns, rows)
  const line = new Float32Array(columns * depth)
  for (let y = 0, at = 0; y < rows; y++) {
    wide(y, 0, columns, line)
    for (let x = 0; x < columns; x++, at++) {
      for (let k = 0; k < depth; k++) {
        values[at * depth + k] = mixed(line[x * depth + k]!, values[at * depth + k]!, known[at]!)
      }
    }
  }
  return film
}

/**
 * Reads a film as if it had a cell for each pixel of a picture: writes the numbers of
 * the pixels from `start` up to, but not including, `end` of row `y` into `line`.
 *
 * @since 0.0.0
 * @category films
 */
export const reader = ({ columns, depth, rows, values }: Film, width: number, height: number) => {
  const across = between(width, columns)
  const down = between(height, rows)
  return (y: number, start: number, end: number, line: Float32Array): void => {
    const above = down.first[y]! * columns
    const below = down.second[y]! * columns
    const lower = down.share[y]!
    for (let x = start; x < end; x++) {
      const left = across.first[x]!
      const right = across.second[x]!
      const later = across.share[x]!
      for (let k = 0; k < depth; k++) {
        line[x * depth + k] = mixed(
          mixed(values[(above + left) * depth + k]!, values[(above + right) * depth + k]!, later),
          mixed(values[(below + left) * depth + k]!, values[(below + right) * depth + k]!, later),
          lower
        )
      }
    }
  }
}

const mixed = (from: number, to: number, share: number): number => from + (to - from) * share

// The two cells whose middles each pixel along one side lies between, and how
// close it is to the second.
interface Between {
  readonly first: Int32Array
  readonly second: Int32Array
  readonly share: Float32Array
}

const between = (pixels: number, cells: number): Between => {
  const first = new Int32Array(pixels)
  const second = new Int32Array(pixels)
  const share = new Float32Array(pixels)
  for (let pixel = 0; pixel < pixels; pixel++) {
    const place = Math.max(0, Math.min(cells - 1, ((pixel + 0.5) * cells) / pixels - 0.5))
    first[pixel] = Math.floor(place)
    second[pixel] = Math.min(cells - 1, first[pixel]! + 1)
    share[pixel] = place - first[pixel]!
  }
  return { first, second, share }
}
