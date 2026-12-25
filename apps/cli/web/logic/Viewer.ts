/**
 * How pictures are looked at: zoomed and moved, both of a comparison alike, and
 * which picture of one run belongs to which of another.
 */
import { Array, Number, Option, Schema } from "effect"
import type { KeptFile } from "../../src/app/contract/AppSchema.ts"

/**
 * How a picture lies in its frame. `x` and `y` are parts of the frame, not
 * pixels, so that one view holds for both frames of a comparison and for the
 * picture of the next run.
 */
export const View = Schema.Struct({ scale: Schema.Finite, x: Schema.Finite, y: Schema.Finite })
export type View = typeof View.Type

/** A place in a frame, or a way across it, in parts of its width and height. */
export const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })
export type Point = typeof Point.Type

interface Size {
  readonly width: number
  readonly height: number
}

export const middle: Point = { x: 0.5, y: 0.5 }

/** The whole picture, as large as its frame takes it. */
export const fitted: View = { scale: 1, x: 0, y: 0 }

// A picture larger than its frame leaves no part of it empty, and a smaller one stands in its middle.
const within = (scale: number, offset: number): number =>
  scale <= 1 ? (1 - scale) / 2 : Number.clamp(offset, { minimum: 1 - scale, maximum: 0 })

/** Shows the picture at a scale. What lies at `at` stays there, as far as the picture's edges let it. */
export const zoomTo = (view: View, scale: number, at: Point): View => {
  const moved = (point: number, offset: number): number =>
    within(scale, point - ((point - offset) * scale) / view.scale)
  return { scale, x: moved(at.x, view.x), y: moved(at.y, view.y) }
}

/**
 * Zooms by a factor, from the whole picture or its own size, whichever is
 * smaller, to eight times the larger of them. `actual` is its `actualScale`.
 */
export const zoomBy = (
  view: View,
  by: { readonly factor: number; readonly at: Point; readonly actual: number }
): View =>
  zoomTo(
    view,
    Number.clamp(view.scale * by.factor, { minimum: Math.min(1, by.actual), maximum: 8 * Math.max(1, by.actual) }),
    by.at
  )

export const moveBy = (view: View, by: Point): View => ({
  scale: view.scale,
  x: within(view.scale, view.x + by.x),
  y: within(view.scale, view.y + by.y)
})

/** The scale at which a picture has its own size: one of its pixels on one of the page's. */
export const actualScale = (frame: Size, picture: Size): number =>
  Math.max(picture.width / frame.width, picture.height / frame.height)

/**
 * How much a turn of the wheel zooms. A pinch on a trackpad arrives as a turn
 * with Ctrl held, in much smaller steps. Some browsers count in lines (`deltaMode` 1).
 */
export const wheelFactor = (wheel: {
  readonly deltaY: number
  readonly deltaMode: number
  readonly ctrlKey: boolean
}): number => {
  const pixels = wheel.deltaMode === 0 ? wheel.deltaY : wheel.deltaY * 16
  return Math.exp(-Number.clamp(pixels, { minimum: -150, maximum: 150 }) / (wheel.ctrlKey ? 100 : 500))
}

/** The view as CSS, for a picture that fills its frame and has its origin at the top left. */
export const transformOf = (view: View): string =>
  `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.scale})`

/**
 * Which file of a run: the node it is from, and how many that node made before
 * it. The same in another run of the workflow, where its number in the list is
 * not: nodes finish in another order, or one of them was cached.
 */
export const Place = Schema.Struct({ nodeId: Schema.String, place: Schema.Int })
export type Place = typeof Place.Type

type Files = ReadonlyArray<KeptFile>

export const placeOf = (files: Files, file: KeptFile): Place => ({
  nodeId: file.nodeId,
  place: Array.filter(files, (other) => other.nodeId === file.nodeId && other.index < file.index).length
})

const fileAt = (files: Files, place: Place): Option.Option<KeptFile> =>
  Array.findFirst(
    files,
    (file) => file.nodeId === place.nodeId && placeOf(files, file).place === place.place
  )

const onlyPicture = (files: Files): Option.Option<KeptFile> => {
  const pictures = Array.filter(files, (file) => file.media === "image")
  return pictures.length === 1 ? Array.head(pictures) : Option.none()
}

/**
 * The file of another run that belongs to `file`. Two runs with one picture
 * each belong together also when the workflow was saved with other node ids.
 */
export const counterpart = (files: Files, file: KeptFile, others: Files): Option.Option<KeptFile> =>
  Option.orElse(fileAt(others, placeOf(files, file)), () =>
    Option.flatMap(onlyPicture(files), () => onlyPicture(others))
  )

/** The file to show: the one that was chosen, in this run or another, or else the run's cover. */
export const shown = (files: Files, chosen: Place | null, cover: number | undefined): Option.Option<KeptFile> =>
  Option.orElse(chosen === null ? Option.none() : fileAt(files, chosen), () =>
    Option.orElse(
      Array.findFirst(files, (file) => file.index === cover),
      () => Array.head(files)
    )
  )
