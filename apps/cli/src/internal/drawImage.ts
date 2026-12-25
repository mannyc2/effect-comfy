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
    return `comfy draw: ${safeLines(this.reason)}`
  }
}

const languages = { wide: "Chinese and Japanese", korean: "Korean" }

/** What a drawing can be written as. */
export type Format = "png" | "svg"

// How high the text of a widget is on the canvas, and in a picture at the least to be read.
const text = { size: 12, least: 7 }

// Says that the size asked for leaves the text too small, and what would not. A
// tile where the workflow has the node is no larger, so that takes a new layout too.
const adviseOnSize = Effect.fnUntraced(function* (
  placed: WorkflowView.WorkflowView,
  settled: WorkflowImage.Options,
  { layout, look, size }: WorkflowImage.Options
) {
  if (size === undefined || look === Look.overview) {
    return
  }
  const { picture } = yield* WorkflowGeometry.make(placed, settled)
  const height = picture.scale * text.size
  if (height < text.least) {
    yield* Console.error(
      `The text of the nodes is about ${Math.max(1, Math.round(height))} pixels high at this size. For larger text, ` +
        `${layout === Layout.saved ? "--layout tidy --look overview" : "--look overview"} draws each node as a tile ` +
        "with its title and one value."
    )
  }
})

const pngOf = Effect.fnUntraced(function* (
  placed: WorkflowView.WorkflowView,
  settled: WorkflowImage.Options,
  files: Fonts.Files
) {
  for (const name of Fonts.missing(yield* WorkflowImage.scene(placed, settled), files)) {
    yield* Console.error(
      `The ${languages[name]} text is left blank: this machine has no typeface for it where one is usually kept. ` +
        "Pass a font file that has it with --font."
    )
  }
  return yield* WorkflowImage.png(placed, settled)
})

/**
 * Draws the view, in each format asked for. Says when its text is too small to
 * read, and what text a PNG leaves blank, for lack of a typeface.
 */
export const draw = Effect.fnUntraced(
  function* (
    view: WorkflowView.WorkflowView,
    options: WorkflowImage.Options,
    { files, png, svg }: { readonly files: Fonts.Files } & Readonly<Record<Format, boolean>>
  ) {
    const placed = yield* WorkflowImage.place(view, options)
    const settled = { ...options, layout: Layout.saved }
    yield* adviseOnSize(placed, settled, options)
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
