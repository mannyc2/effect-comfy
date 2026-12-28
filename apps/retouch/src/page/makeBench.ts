/**
 * The worker's side: holds the photo, its versions, the part and the tries.
 *
 * @since 0.0.0
 */
import { Array, Clock, Effect, Option, Semaphore } from "effect"
import { changed, withPlace } from "../picture/changed.ts"
import { lay } from "../picture/compose.ts"
import { fine } from "../picture/fine.ts"
import * as Measure from "../picture/measure.ts"
import { outlineOf } from "../picture/outline.ts"
import type { Gesture, Matte, Picture, Region } from "../picture/Picture.ts"
import * as Png from "../picture/png.ts"
import * as Pointing from "../picture/pointing.ts"
import { hasMoreColours } from "../picture/profile.ts"
import * as Regions from "../picture/region.ts"
import { type Bench, type Inputs, type Laid, type Opened, type Pointed, SAME, type Surface } from "./Bench.ts"

// The longer side of the small copy that pointing works on.
const SMALL = 1100

// How far past the part the model may paint, as a share of the region's shorter side: a new edge needs room.
const GENEROUS = 0.018

interface Part {
  readonly matte: Matte
  readonly region: Region
  readonly pixels: number
  readonly around: boolean
}

/**
 * What is to change, ready to be laid into: the photo there, its exact edge, and
 * the room the model may paint in, which is a little larger and has the size it draws at.
 */
interface Place {
  readonly region: Region
  readonly before: Picture
  readonly matte: Matte
  readonly allowed: Matte
  readonly around: boolean
}

/** A finished picture, the part as it really changed there (`own`), and the photo with that part in it. */
interface Try {
  readonly place: Place
  readonly tried: Picture
  readonly own: Matte
  readonly laid: Picture
}

interface Version {
  readonly parent: number | undefined
  readonly region: Region
  readonly after: Picture
}

const imageOf = ({ data, height, width }: Picture) => {
  const image = new ImageData(width, height)
  image.data.set(data)
  return image
}

const bitmapOf = (picture: Picture | ImageBitmap | Blob) =>
  Effect.promise(() => createImageBitmap("data" in picture ? imageOf(picture) : picture))

const bytesOf = (file: Blob) =>
  Effect.map(
    Effect.promise(() => file.arrayBuffer()),
    (bytes) => new Uint8Array(bytes)
  )

const isOpaque = ({ data }: Picture) => {
  for (let at = 3; at < data.length; at += 4) {
    if (data[at] !== 255) {
      return false
    }
  }
  return true
}

const pixelsOf = (bitmap: ImageBitmap, width = bitmap.width, height = bitmap.height): Picture => {
  const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!
  context.imageSmoothingQuality = "high"
  context.drawImage(bitmap, 0, 0, width, height)
  return { width, height, data: context.getImageData(0, 0, width, height).data }
}

// ComfyUI saves PNG files, whose pixels are read as they are. Other kinds go through the browser.
const pictureFrom = Effect.fnUntraced(function* (file: Uint8Array): Effect.fn.Return<Picture> {
  const read = file[0] === 137 ? yield* Png.read(file) : Option.none<Picture>()
  return Option.isSome(read) ? read.value : pixelsOf(yield* bitmapOf(new Blob([Uint8Array.from(file)])))
})

const paste = (photo: Picture, piece: Picture, { x, y }: Region): Picture => {
  const data = new Uint8ClampedArray(photo.data)
  for (let row = 0; row < piece.height; row++) {
    data.set(piece.data.subarray(row * piece.width * 4, (row + 1) * piece.width * 4), ((y + row) * photo.width + x) * 4)
  }
  return { ...photo, data }
}

// Each pixel takes the most of those within `reach` of it: first along the rows, then along the columns.
const grown = (matte: Matte, reach: number): Matte => {
  const along = (from: Uint8Array, count: number, length: number, step: number, line: number) => {
    const to = new Uint8Array(from.length)
    for (let n = 0; n < count; n++) {
      for (let i = 0; i < length; i++) {
        let most = 0
        const last = Math.min(length - 1, i + reach)
        for (let j = Math.max(0, i - reach); j <= last && most < 255; j++) {
          most = Math.max(most, from[n * line + j * step]!)
        }
        to[n * line + i * step] = most
      }
    }
    return to
  }
  const { data, height, width } = matte
  return { width, height, data: along(along(data, height, width, 1, width), width, height, width, 1) }
}

const colorOf = ({ data }: Picture, matte: Matte) => {
  const sums = [0, 0, 0]
  let count = 0
  for (let i = 0; i < matte.data.length; i++) {
    if (matte.data[i]! > 200) {
      count++
      for (let c = 0; c < 3; c++) {
        sums[c]! += data[i * 4 + c]!
      }
    }
  }
  return `rgb(${Array.join(
    Array.map(sums, (sum) => `${Math.round(sum / Math.max(count, 1))}`),
    " "
  )})`
}

// Grey wherever the photo is as it was, so that only a change has colour.
const onlyChanged = (before: Picture, after: Picture): Picture => {
  const data = new Uint8ClampedArray(after.data)
  for (let at = 0; at < data.length; at += 4) {
    const same =
      before.data[at] === after.data[at] &&
      before.data[at + 1] === after.data[at + 1] &&
      before.data[at + 2] === after.data[at + 2] &&
      before.data[at + 3] === after.data[at + 3]
    if (same) {
      data[at] = data[at + 1] = data[at + 2] = SAME
    }
  }
  return { ...after, data }
}

// Everything but the part.
const turned = (matte: Matte): Matte => ({ ...matte, data: matte.data.map((value) => 255 - value) })

const together = (one: Matte, other: Matte): Matte => ({
  ...one,
  data: one.data.map((value, at) => Math.max(value, other.data[at]!))
})

// The changes that made version `at` what it is, the first one first.
const lineOf = (versions: ReadonlyMap<number, Version>, at: number | undefined): ReadonlyArray<Version> => {
  const line: globalThis.Array<Version> = []
  for (let next = at === undefined ? undefined : versions.get(at); next !== undefined;) {
    line.unshift(next)
    next = next.parent === undefined ? undefined : versions.get(next.parent)
  }
  return line
}

const allowedFor = (matte: Matte, region: Region, pixels: number, generous: number): Matte => {
  const { height, width } = Regions.modelSize(region, pixels)
  return grown(Regions.resizeMatte(matte, width, height), Math.max(6, Math.round(Math.min(width, height) * generous)))
}

const inputsFor = Effect.fnUntraced(function* (
  { allowed, before }: Place,
  transparent: boolean
): Effect.fn.Return<Inputs> {
  const { height, width } = allowed
  const picture = Regions.resize(before, width, height)
  const mask = new Uint8ClampedArray(width * height * 4)
  allowed.data.forEach((value, i) => {
    const paint = value >= 64 ? 255 : 0
    // White and transparent where the model may paint: ComfyUI's nodes read a mask from either.
    mask.fill(paint, i * 4, i * 4 + 3)
    mask[i * 4 + 3] = 255 - paint
    if (transparent) {
      picture.data[i * 4 + 3] = 255 - paint
    }
  })
  return {
    name: `${yield* Clock.currentTimeMillis}`,
    picture: yield* Png.write(picture),
    mask: yield* Png.write({ width, height, data: mask }),
    width,
    height
  }
})

// A photo as a file, and the picture that the file is to show.
const fileOf = Effect.fnUntraced(function* (
  picture: Picture,
  type: "image/png" | "image/jpeg"
): Effect.fn.Return<{ readonly file: Blob; readonly shows: Picture }> {
  // A canvas rounds the colours of what is half transparent.
  if (type === "image/png" && !isOpaque(picture)) {
    return { file: new Blob([Uint8Array.from(yield* Png.write(picture))], { type }), shows: picture }
  }
  const canvas = new OffscreenCanvas(picture.width, picture.height)
  const context = canvas.getContext("2d", { willReadFrequently: true })!
  // A JPEG has no transparency, and would be black there.
  context.fillStyle = "#fff"
  context.fillRect(0, 0, picture.width, picture.height)
  context.drawImage(yield* bitmapOf(picture), 0, 0)
  const { data } = context.getImageData(0, 0, picture.width, picture.height)
  const file = yield* Effect.promise(() => canvas.convertToBlob({ type, quality: 0.97 }))
  return { file, shows: { ...picture, data } }
})

// The page asked out of order, which is a bug in it.
const needed = <A>(value: A | undefined, what: string): Effect.Effect<A> =>
  value === undefined ? Effect.die(new Error(`There is no ${what} yet`)) : Effect.succeed(value)

/**
 * A bench with nothing on it.
 *
 * @since 0.0.0
 * @category benches
 */
export const makeBench = (): Bench => {
  let original: Picture | undefined
  let photo: Picture | undefined
  let small: Picture | undefined
  let ground: Pointing.Ground | undefined
  let part: Part | undefined
  let place: Place | undefined
  let current: number | undefined
  // What the model is sent is the same for every try at one part. The first try prepares it, and the ones asked for
  // at the same moment wait for that.
  const preparing = Semaphore.makeUnsafe(1)
  let sent: { readonly place: Place; readonly transparent: boolean; readonly inputs: Inputs } | undefined
  // Where each try belongs. Something else may be marked before it is finished.
  const asked = new Map<string, Place>()
  const tries = new Map<string, Try>()
  const versions = new Map<number, Version>()

  const setPhoto = Effect.fnUntraced(function* (next: Picture, bitmap?: ImageBitmap): Effect.fn.Return<Opened> {
    const view = bitmap ?? (yield* bitmapOf(next))
    const share = Math.min(1, SMALL / Math.max(next.width, next.height))
    photo = next
    small = pixelsOf(view, Math.max(1, Math.round(next.width * share)), Math.max(1, Math.round(next.height * share)))
    ground = undefined
    place = undefined
    return { width: next.width, height: next.height, view }
  })

  const sentFor = Effect.fnUntraced(function* (at: Place, transparent: boolean): Effect.fn.Return<Inputs> {
    if (sent === undefined || sent.place !== at || sent.transparent !== transparent) {
      sent = { place: at, transparent, inputs: yield* inputsFor(at, transparent) }
    }
    return sent.inputs
  })

  const placeNow = Effect.gen(function* () {
    if (place === undefined) {
      const { around, matte, pixels, region } = yield* needed(part, "part")
      const from = yield* needed(photo, "photo")
      const edge = fine(from, matte, region)
      const exact = around ? turned(edge) : edge
      place = {
        region,
        before: Regions.cut(from, region),
        matte: exact,
        // What stays as it is gives up no more than its rim.
        allowed: allowedFor(exact, region, pixels, around ? 0 : GENEROUS),
        around
      }
    }
    return place
  })

  const layIn = Effect.fnUntraced(function* (
    id: string,
    { own, place: at, tried }: Omit<Try, "laid">,
    surface: Surface,
    letIn: ReadonlyArray<Region>
  ): Effect.fn.Return<Laid> {
    const { before } = at
    const withPlaces = (from: Matte) =>
      Array.reduce(letIn, from, (taken, spot) => withPlace(before, tried, taken, spot))
    const matte = withPlaces(own)
    const laid = lay({ photo: before, tried, matte, surface, match: true })
    tries.set(id, { place: at, tried, own, laid })
    // What it painted just past the part's edge was allowed, and is left out without a word.
    const allowed = Regions.resizeMatte(at.allowed, matte.width, matte.height)
    const kept = at.around ? { share: 1, spots: [] } : Measure.kept(before, laid, matte)
    return {
      patch: yield* bitmapOf(laid),
      changed: yield* bitmapOf(onlyChanged(before, laid)),
      // Counted against what the person marked and let in, and not against what the try made of it.
      around: Measure.outside(before, laid, withPlaces(at.matte)),
      elsewhere: at.around ? [] : Measure.elsewhere(before, tried, together(matte, allowed)),
      same: kept.share,
      moved: kept.spots,
      seam: Measure.edge({ photo: before, tried, laid, matte }) ?? null
    }
  })

  return {
    open: Effect.fnUntraced(function* (file) {
      const bitmap = yield* bitmapOf(file)
      const reduced = yield* hasMoreColours(yield* bytesOf(file))
      const pixels = pixelsOf(bitmap)
      const opened = yield* setPhoto(pixels, bitmap)
      // Only now, since a photo that can't be opened leaves the page with the one it has.
      asked.clear()
      tries.clear()
      versions.clear()
      part = undefined
      current = undefined
      original = pixels
      return { ...opened, reduced }
    }),
    point: Effect.fnUntraced(function* (gestures, pixels, around) {
      const from = yield* needed(photo, "photo")
      const reduced = yield* needed(small, "photo")
      const scale = from.width / reduced.width
      const scaled = Array.map(gestures, (gesture): Gesture => ({
        ...gesture,
        radius: gesture.radius / scale,
        // The last row of a large photo lies just below the small copy of it.
        points: Array.map(
          gesture.points,
          ([x, y]) =>
            [
              Math.max(0, Math.min(reduced.width - 1, x / scale)),
              Math.max(0, Math.min(reduced.height - 1, y / scale))
            ] as const
        )
      }))
      // The first question after a photo opens has no gestures: it makes the ground ready, while the photo shows.
      ground ??= Pointing.prepare(reduced)
      const matte = Pointing.point(ground, scaled)
      const bounds = Regions.bounds(matte)
      place = undefined
      if (bounds === undefined) {
        part = undefined
        return null
      }
      const box: Region = {
        x: Math.max(0, Math.floor(bounds.x * scale)),
        y: Math.max(0, Math.floor(bounds.y * scale)),
        width: Math.min(from.width, Math.ceil(bounds.width * scale)),
        height: Math.min(from.height, Math.ceil(bounds.height * scale))
      }
      const region: Region = around ? { x: 0, y: 0, width: from.width, height: from.height } : Regions.around(box, from)
      part = { matte, region, pixels, around }
      const covered = matte.data.reduce((sum, value) => sum + value, 0) / 255 / matte.data.length
      const drawn = Regions.modelSize(region, pixels)
      const pointed: Pointed = {
        box,
        around,
        share: covered,
        outline: outlineOf(matte, scale),
        region,
        softer: Math.max(1, region.width / drawn.width),
        color: colorOf(reduced, matte)
      }
      return pointed
    }),
    inputs: Effect.fnUntraced(function* (id, { transparent }) {
      // One that is started again keeps its part, though another one may be marked by now.
      const at = asked.get(id) ?? (yield* placeNow)
      asked.set(id, at)
      return yield* Semaphore.withPermit(preparing, sentFor(at, transparent))
    }),
    lay: Effect.fnUntraced(function* (id, file, surface) {
      const at = yield* needed(asked.get(id), "such try")
      const tried = Regions.resize(yield* pictureFrom(file), at.region.width, at.region.height)
      // The try knows the part better than the person's hand did. What is to stay is only ever what they marked.
      const own = at.around ? at.matte : changed(at.before, tried, at.matte)
      return yield* layIn(id, { place: at, tried, own }, surface, [])
    }),
    again: Effect.fnUntraced(function* (id, surface, letIn) {
      return yield* layIn(id, yield* needed(tries.get(id), "such try"), surface, letIn)
    }),
    keep: Effect.fnUntraced(function* (id, version) {
      const { laid, place: at } = yield* needed(tries.get(id), "such try")
      const kept = yield* setPhoto(paste(yield* needed(photo, "photo"), laid, at.region))
      // Only now: a version whose photo failed would be its own parent once it is kept again.
      versions.set(version, { parent: current, region: at.region, after: laid })
      current = version
      return kept
    }),
    show: Effect.fnUntraced(function* (version) {
      current = versions.has(version) ? version : undefined
      const first = yield* needed(original, "photo")
      return yield* setPhoto(
        Array.reduce(lineOf(versions, current), first, (before, { after, region }) => paste(before, after, region))
      )
    }),
    forget: (ids) =>
      Effect.sync(() => {
        for (const id of ids) {
          asked.delete(id)
          tries.delete(id)
        }
      }),
    save: Effect.fnUntraced(function* (type, id) {
      const shown = yield* needed(photo, "photo")
      const first = yield* needed(original, "photo")
      const it = id === null ? undefined : yield* needed(tries.get(id), "such try")
      const now = it === undefined ? shown : paste(shown, it.laid, it.place.region)
      const { file, shows } = yield* fileOf(now, type)
      const again = yield* pictureFrom(yield* bytesOf(file))
      const { different: changes } = Measure.compared(first, again)
      return { file, own: now.width * now.height - changes, ...Measure.compared(shows, again) }
    })
  }
}
