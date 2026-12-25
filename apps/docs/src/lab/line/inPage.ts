/** The lab as the page has it: its picture is the site's, and its text is measured where it is shown. */
import { Effect, Stream } from "effect"
import { Text } from "effect-diagram"
import { bytesAt } from "../bytesAt.ts"
import * as Lab from "./lab.ts"
import { picture } from "./picture.ts"
import { told } from "./told.ts"

export const make = Effect.map(Lab.make({ href: picture, bytes: bytesAt(picture) }), ({ move, run }) => ({
  move,
  run: () => told(run()).pipe(Stream.provide(Text.layerCanvas))
}))
