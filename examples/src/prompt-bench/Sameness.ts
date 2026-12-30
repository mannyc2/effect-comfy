/**
 * Pure TypeScript measure of whether two pictures of one idea vary enough.
 *
 * Each PNG is decoded and box-downsampled to a 24 x 24 RGB thumbnail, then
 * converted to CIE Lab (D65):
 * - `layout`: Pearson correlation of the two mean-centered thumbnails (`1` =
 *   same layout and palette distribution, `0` = unrelated; lower means more
 *   variety).
 * - `colour`: Euclidean distance between their average CIE Lab colours (`0` =
 *   identical average colour, ~2 is just visible; higher means more variety).
 */
import { Array, Bytes, Effect, Option, Record, Schema, Stream } from "effect"
import { Artifact, Compare, type EvalError, type Report } from "effect-comfy/eval"

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const THUMB = 24
const latin1 = new TextDecoder("latin1")

export class InvalidPng extends Schema.TaggedError<InvalidPng, { readonly brand: unique symbol }>()("InvalidPng", {
  message: Schema.String
}) {}

export interface Sameness {
  readonly layout: number
  readonly colour: number
}

interface RawRgb {
  readonly width: number
  readonly height: number
  readonly rgb: Uint8Array
}

const inflate = (compressed: Uint8Array): Effect.Effect<Uint8Array, InvalidPng> =>
  Stream.fromReadableStream({
    evaluate: (): ReadableStream<Uint8Array> =>
      Stream.toReadableStream(Stream.make(compressed.slice())).pipeThrough(new DecompressionStream("deflate")),
    onError: () => new InvalidPng({ message: "Could not inflate PNG IDAT stream" })
  }).pipe(Stream.mkUint8Array)

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

const unfilter = (stored: Uint8Array, width: number, height: number, bpp: number): Option.Option<Uint8Array> => {
  const stride = width * bpp
  if (stored.length < height * (stride + 1)) {
    return Option.none()
  }
  const input = new DataView(stored.buffer, stored.byteOffset, stored.byteLength)
  const rows = new Uint8Array(height * stride)
  const output = new DataView(rows.buffer)
  for (let y = 0; y < height; y++) {
    const filter = input.getUint8(y * (stride + 1))
    if (filter > 4) {
      return Option.none()
    }
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const raw = input.getUint8(y * (stride + 1) + 1 + x)
      const left = x < bpp ? 0 : output.getUint8(at - bpp)
      const up = y === 0 ? 0 : output.getUint8(at - stride)
      const upLeft = x < bpp || y === 0 ? 0 : output.getUint8(at - stride - bpp)
      const pred =
        filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? (left + up) >> 1
              : filter === 4
                ? paeth(left, up, upLeft)
                : 0
      output.setUint8(at, (raw + pred) & 0xff)
    }
  }
  return Option.some(rows)
}

/** Decodes an 8-bit non-interlaced PNG (RGB, RGBA, grayscale, grayscale+alpha, or indexed PLTE) to RGB bytes. */
export const decodePngRgb = Effect.fnUntraced(function* (bytes: Uint8Array): Effect.fn.Return<RawRgb, InvalidPng> {
  if (bytes.length < 33 || !Bytes.Equivalence(bytes.subarray(0, 8), PNG_SIG)) {
    return yield* new InvalidPng({ message: "Not a PNG file" })
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let palette: Uint8Array | undefined
  const idatParts: Array<Uint8Array> = []
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset)
    const type = latin1.decode(bytes.subarray(offset + 4, offset + 8))
    const start = offset + 8
    const end = start + length
    if (end + 4 > bytes.length) {
      return yield* new InvalidPng({ message: `Truncated ${type} chunk` })
    }
    const data = bytes.subarray(start, end)
    if (type === "IHDR") {
      if (data.length < 13) {
        return yield* new InvalidPng({ message: "Short IHDR chunk" })
      }
      const ihdr = new DataView(data.buffer, data.byteOffset, data.byteLength)
      width = ihdr.getUint32(0)
      height = ihdr.getUint32(4)
      bitDepth = ihdr.getUint8(8)
      colorType = ihdr.getUint8(9)
      interlace = ihdr.getUint8(12)
    } else if (type === "PLTE") {
      palette = data
    } else if (type === "IDAT") {
      idatParts.push(data)
    } else if (type === "IEND") {
      break
    }
    offset = end + 4
  }
  if (width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0) {
    return yield* new InvalidPng({
      message: `Unsupported PNG format (${width}x${height}, depth ${bitDepth}, interlace ${interlace})`
    })
  }
  const bpp =
    colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 0 || colorType === 3 ? 1 : colorType === 4 ? 2 : 0
  if (bpp === 0) {
    return yield* new InvalidPng({ message: `Unsupported PNG color type ${colorType}` })
  }
  const inflated = yield* inflate(Bytes.concat(idatParts))
  const rows = unfilter(inflated, width, height, bpp)
  if (Option.isNone(rows)) {
    return yield* new InvalidPng({ message: "Corrupt PNG scanlines" })
  }
  const src = new DataView(rows.value.buffer, rows.value.byteOffset, rows.value.byteLength)
  const rgb = new Uint8Array(width * height * 3)
  const dst = new DataView(rgb.buffer)
  const plte = palette === undefined ? undefined : new DataView(palette.buffer, palette.byteOffset, palette.byteLength)
  for (let i = 0; i < width * height; i++) {
    const o = i * 3
    if (colorType === 2 || colorType === 6) {
      const s = i * bpp
      dst.setUint8(o, src.getUint8(s))
      dst.setUint8(o + 1, src.getUint8(s + 1))
      dst.setUint8(o + 2, src.getUint8(s + 2))
    } else if (colorType === 0 || colorType === 4) {
      const g = src.getUint8(i * bpp)
      dst.setUint8(o, g)
      dst.setUint8(o + 1, g)
      dst.setUint8(o + 2, g)
    } else {
      const idx = src.getUint8(i) * 3
      if (plte === undefined || idx + 2 >= plte.byteLength) {
        return yield* new InvalidPng({ message: "Missing or short PLTE palette" })
      }
      dst.setUint8(o, plte.getUint8(idx))
      dst.setUint8(o + 1, plte.getUint8(idx + 1))
      dst.setUint8(o + 2, plte.getUint8(idx + 2))
    }
  }
  return { width, height, rgb }
})

const linearize = (channel: number): number => {
  const c = channel / 255
  return c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92
}

const labF = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)

const rgbToLab = (r: number, g: number, b: number): readonly [l: number, a: number, b: number] => {
  const rl = linearize(r)
  const gl = linearize(g)
  const bl = linearize(b)
  const x = (0.4124 * rl + 0.3576 * gl + 0.1805 * bl) / 0.9505
  const y = 0.2126 * rl + 0.7152 * gl + 0.0722 * bl
  const z = (0.0193 * rl + 0.1192 * gl + 0.9505 * bl) / 1.089
  const fx = labF(x)
  const fy = labF(y)
  const fz = labF(z)
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)] as const
}

/** Box-downsamples an RGB image to 24 x 24 and converts each cell to CIE Lab. */
const labThumbnail = ({ height, rgb, width }: RawRgb): Float64Array => {
  const src = new DataView(rgb.buffer, rgb.byteOffset, rgb.byteLength)
  const out = new Float64Array(THUMB * THUMB * 3)
  for (let ty = 0; ty < THUMB; ty++) {
    const y0 = Math.floor((ty * height) / THUMB)
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * height) / THUMB))
    for (let tx = 0; tx < THUMB; tx++) {
      const x0 = Math.floor((tx * width) / THUMB)
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * width) / THUMB))
      let sr = 0
      let sg = 0
      let sb = 0
      let count = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const at = (y * width + x) * 3
          sr += src.getUint8(at)
          sg += src.getUint8(at + 1)
          sb += src.getUint8(at + 2)
          count++
        }
      }
      const [l, a, b] = rgbToLab(sr / count, sg / count, sb / count)
      const idx = (ty * THUMB + tx) * 3
      out[idx] = l
      out[idx + 1] = a
      out[idx + 2] = b
    }
  }
  return out
}

const meanChannels = (lab: Float64Array): readonly [number, number, number] => {
  const pixels = lab.length / 3
  let l = 0
  let a = 0
  let b = 0
  for (let i = 0; i < lab.length; i += 3) {
    l += lab[i] ?? 0
    a += lab[i + 1] ?? 0
    b += lab[i + 2] ?? 0
  }
  return [l / pixels, a / pixels, b / pixels] as const
}

/** Computes layout correlation and mean CIE Lab colour distance between two PNGs. */
export const measurePngs = Effect.fnUntraced(function* (
  first: Uint8Array,
  second: Uint8Array
): Effect.fn.Return<Sameness, InvalidPng> {
  const [rawA, rawB] = yield* Effect.all([decodePngRgb(first), decodePngRgb(second)], { concurrency: 2 })
  const a = labThumbnail(rawA)
  const b = labThumbnail(rawB)
  const meanA = meanChannels(a)
  const meanB = meanChannels(b)
  const colour = Math.hypot(meanA[0] - meanB[0], meanA[1] - meanB[1], meanA[2] - meanB[2])

  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const c = i % 3
    const da = (a[i] ?? 0) - (meanA[c] ?? 0)
    const db = (b[i] ?? 0) - (meanB[c] ?? 0)
    dot += da * db
    normA += da * da
    normB += db * db
  }
  const denom = Math.sqrt(normA * normB)
  const layout = denom === 0 ? (normA === 0 && normB === 0 ? 1 : 0) : dot / denom
  return { layout, colour }
})

const armPairScores = Effect.fnUntraced(function* (
  report: Report.Report,
  armId: string,
  trialA: string,
  trialB: string
): Effect.fn.Return<
  { readonly layout: ReadonlyArray<Compare.Scored>; readonly colour: ReadonlyArray<Compare.Scored> },
  EvalError.StoreError,
  Artifact.Artifacts
> {
  const cells = Array.filter(report.cells, (cell) => cell.armId === armId)
  const byCase = Record.fromIterableWith(
    Array.dedupe(Array.map(cells, ({ caseId }) => caseId)),
    (caseId) => [caseId, Array.filter(cells, (cell) => cell.caseId === caseId)] as const
  )
  const layout: Array<Compare.Scored> = []
  const colour: Array<Compare.Scored> = []
  for (const [caseId, group] of Record.toEntries(byCase)) {
    const first = Array.findFirst(group, (cell) => cell.trialId === trialA)
    const second = Array.findFirst(group, (cell) => cell.trialId === trialB)
    const artA = Option.flatMap(first, (cell) => Array.head(cell.artifacts))
    const artB = Option.flatMap(second, (cell) => Array.head(cell.artifacts))
    if (Option.isNone(artA) || Option.isNone(artB)) {
      layout.push({ caseId, trialId: `${trialA}-${trialB}`, score: "failed" })
      colour.push({ caseId, trialId: `${trialA}-${trialB}`, score: "failed" })
      continue
    }
    const [bytesA, bytesB] = yield* Effect.all([Artifact.get(artA.value), Artifact.get(artB.value)], { concurrency: 2 })
    const measured = yield* Effect.option(measurePngs(bytesA, bytesB))
    if (Option.isNone(measured)) {
      layout.push({ caseId, trialId: `${trialA}-${trialB}`, score: "unscored" })
      colour.push({ caseId, trialId: `${trialA}-${trialB}`, score: "unscored" })
    } else {
      layout.push({ caseId, trialId: `${trialA}-${trialB}`, score: measured.value.layout })
      colour.push({ caseId, trialId: `${trialA}-${trialB}`, score: measured.value.colour })
    }
  }
  return { layout, colour }
})

/**
 * Compares trial-to-trial variety between two arms of a report using
 * `Compare.scores`: lower `layout` correlation and higher `colour` distance
 * indicate more varied pictures across seeds.
 */
export const compareVariety = Effect.fnUntraced(function* (
  report: Report.Report,
  baseline: string,
  candidate: string,
  trials: readonly [first: string, second: string] = ["1", "2"]
) {
  const [base, cand] = yield* Effect.all(
    [armPairScores(report, baseline, trials[0], trials[1]), armPairScores(report, candidate, trials[0], trials[1])],
    { concurrency: 2 }
  )
  return {
    layout: Compare.scores(base.layout, cand.layout),
    colour: Compare.scores(base.colour, cand.colour)
  }
})
