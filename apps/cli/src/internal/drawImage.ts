/**
 * The bytes of a drawing: an SVG or a PNG, with the typefaces its text needs.
 */
import { Console, Effect, Layer, Schema } from "effect"
import { CliError } from "effect/cli"
import { Fonts, Layout, WorkflowImage, type WorkflowView } from "effect-comfy/draw"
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

/** Draws the view. Says what text a PNG leaves blank, for lack of a typeface. */
export const draw = Effect.fnUntraced(
  function* (
    view: WorkflowView.WorkflowView,
    options: WorkflowImage.Options,
    { files, format }: { readonly files: Fonts.Files; readonly format: Format }
  ) {
    if (format === "svg") {
      return new TextEncoder().encode(yield* WorkflowImage.svg(view, options))
    }
    const placed = yield* WorkflowImage.place(view, options)
    const settled = { ...options, layout: Layout.saved }
    for (const name of Fonts.missing(yield* WorkflowImage.scene(placed, settled), files)) {
      yield* Console.error(
        `The ${languages[name]} text is left blank: this machine has no typeface for it where one is usually kept. ` +
          "Pass a font file that has it with --font."
      )
    }
    return yield* WorkflowImage.png(placed, settled)
  },
  (self, _view, _options, { files }) =>
    Effect.scoped(
      Effect.flatMap(Layer.build(WorkflowImage.layerWith(files)), (context) => Effect.provideContext(self, context))
    ),
  Effect.catchTag("DrawFailed", ({ message }) => Effect.fail(new NotDrawn({ reason: message })))
)
