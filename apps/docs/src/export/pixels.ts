/**
 * Turns an SVG into a PNG, with a canvas. The page has one anyway, and it has
 * the visitor's own typefaces for Chinese, Japanese and Korean, which are too
 * large to send along.
 */
import { Effect } from "effect"
import { CannotDraw } from "./Drawing.ts"

export interface Size {
  readonly width: number
  readonly height: number
}

/** The most that a canvas has on an iPhone, and what the library keeps to on one side. */
const most = 16_000_000
const longest = 8000

/** How large a PNG is that has `scale` pixels to each of the picture's, or as many as there can be. */
export const pixelsOf = ({ height, width }: Size, scale: number): Size => {
  const sharp = Math.min(scale, longest / Math.max(width, height), Math.sqrt(most / (width * height)))
  return { width: Math.round(width * sharp), height: Math.round(height * sharp) }
}

const cannot = (reason: string) => new CannotDraw({ reason })

const loaded = (svg: string) =>
  Effect.gen(function* () {
    const address = yield* Effect.acquireRelease(
      Effect.sync(() => URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))),
      (each) => Effect.sync(() => URL.revokeObjectURL(each))
    )
    const image = new Image()
    image.src = address
    yield* Effect.tryPromise({
      try: () => image.decode(),
      catch: () => cannot("This browser could not read the picture. Download it as an SVG.")
    })
    return image
  })

export const png = Effect.fnUntraced(function* (svg: string, { height, width }: Size) {
  const image = yield* loaded(svg)
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  if (context === null) {
    return yield* cannot("This browser gave no canvas to draw the PNG on. Download an SVG.")
  }
  context.drawImage(image, 0, 0, width, height)
  return yield* Effect.callback<Blob, CannotDraw>((resume) => {
    canvas.toBlob((blob) => {
      resume(
        blob === null
          ? Effect.fail(cannot("The picture is too large for this browser. Choose a smaller size, or an SVG."))
          : Effect.succeed(blob)
      )
    }, "image/png")
  })
}, Effect.scoped)
