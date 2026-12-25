/** Measures text as the site's fonts set it, for the drawings that the build makes. */
import { Layer } from "effect"
import { Text } from "effect-diagram"
import * as FontFiles from "effect-diagram/FontFiles"

export const layer = Text.layerTables.pipe(Layer.provide(FontFiles.layer({ Recursive: "fonts/recursive.ttf" })))
