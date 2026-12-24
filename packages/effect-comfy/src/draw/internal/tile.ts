/**
 * What the editor repeats over the canvas: a small picture, laid over the
 * theme's canvas color at half strength. A drawing repeats it as a path for
 * each of its colors.
 */
import * as Color from "@effect-diagram/scene/Color"
import { Array, Bytes, Effect, Option, Order, Ref, Result, String } from "effect"
import { Base64 } from "effect/encoding"
import * as Png from "../../internal/png.ts"
import type { Tile } from "../Theme.ts"
import type { Box } from "../WorkflowView.ts"

/** Red, green, blue and alpha of each pixel, row by row. */
export interface Picture {
  readonly width: number
  readonly height: number
  readonly pixels: Uint8Array
}

/** The color of the canvas, and what repeats on it. */
export interface Background {
  readonly canvas: string
  readonly tile: Option.Option<Tile>
}

// -----------------------------------------------------------------------------
// From pixels to shapes
// -----------------------------------------------------------------------------

// A tile has no more colors than this, and no more boxes. A picture that has is
// a photograph, or as good as one.
const MOST_COLORS = 32
const MOST_BOXES = 5000

// The boxes that cover the pixels at `places` in a picture `width` wide: runs of
// a row, each as far down as the rows below have the same run.
const boxesOf = (places: ReadonlySet<number>, width: number): ReadonlyArray<Box> => {
  const left = new Set(places)
  const boxes: Array<Box> = []
  for (const start of left) {
    const x = start % width
    let across = 1
    while (x + across < width && left.has(start + across)) {
      across++
    }
    const run = Array.makeBy(across, (index) => start + index)
    let down = 0
    while (Array.every(run, (at) => left.has(at + down * width))) {
      for (const at of run) {
        left.delete(at + down * width)
      }
      down++
    }
    boxes.push({ x, y: (start - x) / width, width: across, height: down })
  }
  return boxes
}

const pathOf = (boxes: ReadonlyArray<Box>): string =>
  Array.join(
    Array.map(boxes, ({ height, width, x, y }) => `M${x} ${y}h${width}v${height}h${-width}z`),
    ""
  )

const hex = (color: number): string => Color.hex(color >> 16, (color >> 8) & 255, color & 255)

/**
 * A picture repeated over a canvas of one color. Its most common color is the
 * canvas's then, and the others are shapes on it. Of a photograph, and of a
 * picture that is not square, which cannot be repeated, only the color stays.
 */
export const laidOver = (canvas: string, { height, pixels, width }: Picture): Background => {
  const [red, green, blue] = Option.getOrElse(Color.rgba(canvas), (): Color.Rgba => [0, 0, 0, 1])
  const samples = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  const count = width * height
  const sums: [number, number, number] = [0, 0, 0]
  const places = new Map<number, Set<number>>()
  for (let at = 0; at < count; at++) {
    const alpha = samples.getUint8(at * 4 + 3)
    const mixed = (channel: 0 | 1 | 2, under: number): number => {
      const value = Math.floor((samples.getUint8(at * 4 + channel) * alpha + under * (510 - alpha)) / 510)
      sums[channel] += value
      return value
    }
    const color = (mixed(0, red) << 16) | (mixed(1, green) << 8) | mixed(2, blue)
    if (places.size <= MOST_COLORS) {
      const alike = places.get(color)
      if (alike === undefined) {
        places.set(color, new Set([at]))
      } else {
        alike.add(at)
      }
    }
  }
  if (places.size > MOST_COLORS) {
    return { canvas: Color.hex(sums[0] / count, sums[1] / count, sums[2] / count), tile: Option.none() }
  }
  const [ground, ...others] = Array.sort(
    Array.fromIterable(places),
    Order.mapInput(Order.flip(Order.Number), ([, alike]: readonly [number, ReadonlySet<number>]) => alike.size)
  )
  if (ground === undefined) {
    return { canvas, tile: Option.none() }
  }
  const shapes = Array.map(others, ([color, alike]) => [color, boxesOf(alike, width)] as const)
  const boxes = Array.reduce(shapes, 0, (sum, [, each]) => sum + each.length)
  return {
    canvas: hex(ground[0]),
    tile:
      width === height && boxes > 0 && boxes <= MOST_BOXES
        ? Option.some({
            size: width,
            shapes: Array.map(shapes, ([color, each]) => ({ color: hex(color), path: pathOf(each) }))
          })
        : Option.none()
  }
}

// -----------------------------------------------------------------------------
// The tiles themselves
// -----------------------------------------------------------------------------

// The tile of ComfyUI's own themes, in three greys: a line every 10 pixels, and
// a wider one along two of the edges, where one tile meets the next.
const lined = (ground: number, line: number, edge: number): Picture => {
  const side = 100
  const pixels = new Uint8Array(side * side * 4).fill(255)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const at = (y * side + x) * 4
      const onLine = x === 1 || y === 1 || x % 10 === 0 || y % 10 === 0
      pixels.fill(x === 0 || y === 0 ? edge : onLine ? line : ground, at, at + 3)
    }
  }
  return { width: side, height: side, pixels }
}

/** The tile of the dark theme, and of a dark one that has none of its own. */
export const dark = lined(34, 25, 20)

/** The tile of the light theme, and of a light one that has none of its own. */
export const light = lined(221, 230, 235)

// What a row's filter took off a byte, from the byte before it, the one above it
// and the one before that.
const guessed = (filter: number, before: number, above: number, corner: number): number => {
  if (filter === 4) {
    const guess = before + above - corner
    const [a, b, c] = [Math.abs(guess - before), Math.abs(guess - above), Math.abs(guess - corner)]
    return a <= b && a <= c ? before : b <= c ? above : corner
  }
  return filter === 1 ? before : filter === 2 ? above : filter === 3 ? (before + above) >> 1 : 0
}

// The rows of a PNG without their filters. `step` is how many bytes back the
// pixel before is.
const unfiltered = (raw: Uint8Array, height: number, stride: number, step: number): DataView => {
  const stored = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const rows = new DataView(new ArrayBuffer(height * stride))
  for (let y = 0; y < height; y++) {
    const filter = stored.getUint8(y * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const before = x < step ? 0 : rows.getUint8(at - step)
      const above = y === 0 ? 0 : rows.getUint8(at - stride)
      const corner = x < step || y === 0 ? 0 : rows.getUint8(at - stride - step)
      rows.setUint8(at, stored.getUint8(at + y + 1) + guessed(filter, before, above, corner))
    }
  }
  return rows
}

// How many samples a pixel has, and how many bits each can be, by PNG's color
// type: grey, red green and blue, a place in a palette, and the first two with
// alpha.
const layouts = new Map([
  [0, { samples: 1, depths: [1, 2, 4, 8, 16] }],
  [2, { samples: 3, depths: [8, 16] }],
  [3, { samples: 1, depths: [1, 2, 4, 8] }],
  [4, { samples: 2, depths: [8, 16] }],
  [6, { samples: 4, depths: [8, 16] }]
])

// The most pixels a tile has.
const MOST_PIXELS = 1024 * 1024

// The pixels of a PNG, when it is no larger than a tile and not interlaced, or
// why there are none.
const fromPng = Effect.fnUntraced(function* (bytes: Uint8Array): Effect.fn.Return<Picture, string> {
  const chunks = yield* Png.chunksOf(bytes)
  const dataOf = (each: string): Uint8Array =>
    Bytes.concat(Array.flatMap(chunks, ({ data, type: own }) => (own === each ? [data] : [])))
  const header = dataOf("IHDR")
  if (header.length < 13) {
    return yield* Effect.fail("it has no header")
  }
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const [width, height] = [view.getUint32(0), view.getUint32(4)]
  const [depth, type] = [view.getUint8(8), view.getUint8(9)]
  const layout = layouts.get(type)
  // How it is compressed, filtered and interlaced: the one way that PNG has of
  // the first two, and not at all.
  const isPlain = Array.every([10, 11, 12], (at) => view.getUint8(at) === 0)
  if (layout === undefined || !Array.contains(layout.depths, depth) || !isPlain) {
    return yield* Effect.fail("PNG has no such pixels, or they are interlaced")
  }
  if (width * height === 0 || width * height > MOST_PIXELS) {
    return yield* Effect.fail("it is not the size of a tile")
  }
  const { samples } = layout
  const stride = Math.ceil((width * samples * depth) / 8)
  const size = height * (stride + 1)
  const raw = yield* Png.inflate(dataOf("IDAT"), yield* Ref.make(size))
  if (raw.length < size) {
    return yield* Effect.fail("it has fewer pixels than its size says")
  }
  const rows = unfiltered(raw, height, stride, Math.max(1, (samples * depth) >> 3))
  // Of a sample of 16 bits only the first 8 are read.
  const sample = (y: number, index: number): number => {
    const bit = index * depth
    const byte = rows.getUint8(y * stride + (bit >> 3))
    return depth >= 8 ? byte : (byte >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)
  }
  const [palette, alphas] = [dataOf("PLTE"), dataOf("tRNS")]
  const pixels = new Uint8Array(width * height * 4).fill(255)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const own = Array.makeBy(samples, (index) => sample(y, x * samples + index))
      const [first] = own
      const at = (y * width + x) * 4
      if (type === 3) {
        pixels.set(palette.subarray(first * 3, first * 3 + 3), at)
        pixels.set(alphas.subarray(first, first + 1), at + 3)
      } else if (samples <= 2) {
        pixels.fill(depth < 8 ? Math.round((first * 255) / ((1 << depth) - 1)) : first, at, at + 3)
        pixels.set(Array.drop(own, 1), at + 3)
      } else {
        pixels.set(own, at)
      }
    }
  }
  return { width, height, pixels }
})

const asPng = "data:image/png;base64,"

/**
 * The picture a theme names, when the theme holds it as a PNG. ComfyUI's light
 * theme has a GIF, the one a theme is likely to have, for which `own` stands in.
 */
export const read = (image: string, own: Picture): Effect.Effect<Option.Option<Picture>> =>
  String.startsWith(image, asPng)
    ? Result.match(Base64.decode(String.slice(image, asPng.length)), {
        onFailure: () => Effect.succeedNone,
        onSuccess: (bytes) => Effect.option(fromPng(bytes))
      })
    : Effect.succeed(String.startsWith(image, "data:image/gif") ? Option.some(own) : Option.none())
