/**
 * The bytes of a drawing: an SVG or a PNG, with the typefaces its text needs.
 */
import { Console, Effect, Layer, Option, Schema } from "effect"
import { CliError } from "effect/cli"
import { Fonts, Layout, Look, WorkflowGeometry, WorkflowImage, type WorkflowView } from "effect-comfy/draw"
import { safeLines } from "./unusable.ts"

/** The workflow could not be drawn; it says why. */
export class NotDrawn extends Schema.TaggedError<NotDrawn, { readonly brand: unique symbol }>()("NotDrawn", {
  reason: Schema.String
}) {
  override get [CliError.userMessage](): string {
    return `comfy: ${safeLines(this.reason)}`
  }
}

const notFound = "this machine has no typeface for it where one is usually kept"
/** What a PNG leaves blank, by the font file it lacks, and why. */
export const blanks: Readonly<Record<keyof Fonts.Files, string>> = {
  wide: `The Chinese and Japanese text is left blank: ${notFound}.`,
  korean: `The Korean text is left blank: ${notFound}.`,
  other: "The text in Arabic, Hebrew, Thai, Hindi or another such script is left blank: comfy has no typeface for it."
}

/** What a drawing can be written as. */
export type Format = "png" | "svg"

// How high the text of a widget is on the canvas, and in a picture at the least to be read.
const text = { size: 12, least: 7 }

// The nodes in their places, and how high their text is in the picture.
const placedIn = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, options: WorkflowImage.Options) {
  const placed = yield* WorkflowImage.place(view, options)
  const settled = { ...options, layout: Layout.saved }
  const { picture } = yield* WorkflowGeometry.make(placed, settled)
  return { placed, settled, height: picture.scale * text.size }
})

const pixels = (height: number): string => {
  const count = Math.max(1, Math.round(height))
  return `${count} ${count === 1 ? "pixel" : "pixels"} high at this size`
}

// The nodes in the look asked for. Without one that is Nodes 2.0, or the overview
// where the size asked for leaves the text of that too small. It says so when the
// text is too small, or would have been.
const settle = Effect.fnUntraced(function* (view: WorkflowView.WorkflowView, options: WorkflowImage.Options) {
  const { layout, look, size } = options
  const whole = yield* placedIn(view, options)
  if (size === undefined || look === Look.overview || whole.height >= text.least) {
    return whole
  }
  // Tiles are only larger closer together, so where the workflow has its nodes they take another layout.
  const isSaved = layout === Layout.saved
  const tiles = yield* placedIn(view, { ...options, look: Look.overview, layout: isSaved ? Layout.tidy : layout })
  // A workflow too large to lay out keeps its places in any look.
  if (tiles.height < whole.height * 1.2) {
    yield* Console.error(
      `The text of the nodes is about ${pixels(whole.height)}. --only and --subgraph draw a part of the workflow.`
    )
    return whole
  }
  if (look !== undefined || isSaved) {
    yield* Console.error(
      `The text of the nodes is about ${pixels(whole.height)}. For larger text, ` +
        `${isSaved ? "--layout tidy --look overview" : "--look overview"} draws each node as a tile ` +
        "with its title and one value."
    )
    return whole
  }
  yield* Console.error(
    `The text of the nodes would be about ${pixels(whole.height)}, so each is drawn as a tile with its title and ` +
      "one value. --look nodes2 draws them whole."
  )
  return tiles
})

const pngOf = Effect.fnUntraced(function* (
  placed: WorkflowView.WorkflowView,
  settled: WorkflowImage.Options,
  files: Fonts.Files
) {
  for (const name of Fonts.missing(yield* WorkflowImage.scene(placed, settled), files)) {
    yield* Console.error(`${blanks[name]} Pass a font file with --font that has it and the picture's other scripts.`)
  }
  return yield* WorkflowImage.png(placed, settled)
})

/**
 * Draws the view, in each format asked for. Without a look it is Nodes 2.0, or the
 * overview where that has text too small to read, and says which. It also says
 * what text a PNG leaves blank, for lack of a typeface.
 */
export const draw = Effect.fnUntraced(
  function* (
    view: WorkflowView.WorkflowView,
    options: WorkflowImage.Options,
    { files, png, svg }: { readonly files: Fonts.Files } & Readonly<Record<Format, boolean>>
  ) {
    const { placed, settled } = yield* settle(view, options)
    return {
      png: png ? Option.some(yield* pngOf(placed, settled, files)) : Option.none(),
      svg: svg ? Option.some(new TextEncoder().encode(yield* WorkflowImage.svg(placed, settled))) : Option.none()
    }
  },
  (self, _view, _options, { files }) =>
    Effect.scoped(
      Effect.flatMap(Layer.build(WorkflowImage.layerWith(files)), (context) => Effect.provideContext(self, context))
    ),
  Effect.catchTag("DrawFailed", ({ message }) => Effect.fail(new NotDrawn({ reason: message })))
)
