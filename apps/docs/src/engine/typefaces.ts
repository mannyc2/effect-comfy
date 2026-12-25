/** The typefaces that the text of a drawing is measured with, from this site. */
import { Context, Effect, Layer } from "effect"
import { HttpClient } from "effect/http"
import { Fonts } from "effect-comfy/draw"
import mono from "effect-comfy/fonts/dejavu-sans-mono.ttf?url"
import regular from "effect-comfy/fonts/inter-400.ttf?url"
import italic from "effect-comfy/fonts/inter-400-italic.ttf?url"
import medium from "effect-comfy/fonts/inter-500.ttf?url"
import bold from "effect-comfy/fonts/inter-700.ttf?url"
import boldItalic from "effect-comfy/fonts/inter-700-italic.ttf?url"
import emoji from "effect-comfy/fonts/noto-emoji.ttf?url"
import { Text } from "effect-diagram"
import { once } from "../app/once.ts"

const urls: Readonly<Record<Fonts.BundledFile, string>> = {
  "inter-400.ttf": regular,
  "inter-400-italic.ttf": italic,
  "inter-500.ttf": medium,
  "inter-700.ttf": bold,
  "inter-700-italic.ttf": boldItalic,
  "dejavu-sans-mono.ttf": mono,
  "noto-emoji.ttf": emoji
}

export const layer = Layer.unwrap(
  Effect.map(HttpClient.HttpClient, (client) =>
    Fonts.layerFrom((file) =>
      Effect.map(
        Effect.flatMap(HttpClient.filterStatusOk(client).get(urls[file]), (response) => response.arrayBuffer),
        (bytes) => new Uint8Array(bytes)
      )
    )
  )
)

/** Every letter of the face that prompts are in is this wide, for a size of 1. */
const monoWidth = 0.602

/** Other typefaces, of about the same widths, which need no file. */
const rough = Text.Fonts.of({
  ...Text.fontsBuiltin,
  table: ({ family }) =>
    Effect.succeed(
      family === Fonts.mono
        ? { ...Text.builtin, advance: () => monoWidth * Text.builtin.unitsPerEm, kern: () => 0 }
        : Text.builtin
    )
})

/**
 * Gives the typefaces, which load when something is first drawn. While they
 * don't, text is measured roughly, since a drawing that is a little off is
 * better than none. The next one asks for them again.
 */
export const orRough = Effect.map(
  once(Effect.map(Layer.build(layer), (fonts) => Context.get(fonts, Text.Fonts))),
  (loaded) => Effect.orElseSucceed(loaded, () => rough)
)
