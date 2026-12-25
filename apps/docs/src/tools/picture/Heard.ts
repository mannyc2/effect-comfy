/** What the export panel does, for the page around it, which writes the same down as a command and as code. */
import { Context, Effect, Layer, PubSub, Schema, Stream } from "effect"
import { UiSchema } from "effect/ui"
import { Picture } from "../../export/commands.ts"
import { Settings } from "../../export/Settings.ts"

const Size = Schema.Struct({ width: Schema.Finite, height: Schema.Finite })

export const Told = UiSchema.TaggedEnum({
  /** It asked for a picture. */
  Asked: { settings: Settings, pictures: Schema.Array(Picture) },
  /** It got one, of this size. */
  Drew: { size: Size },
  /** It wrote a file. A PNG has this many pixels. */
  Saved: { format: Schema.Literals(["png", "svg"]), pixels: Size, holdsWorkflow: Schema.Boolean }
})
export type Told = typeof Told.Type

export class Heard extends Context.Service<
  Heard,
  { readonly tell: (told: Told) => Effect.Effect<void>; readonly told: Stream.Stream<Told> }
>()("docs/tools/picture/Heard") {}

export const layer = Layer.effect(
  Heard,
  // The panel can ask for its first picture before anyone listens.
  Effect.map(PubSub.unbounded<Told>({ replay: 2 }), (all) =>
    Heard.of({ tell: (told) => Effect.asVoid(PubSub.publish(all, told)), told: Stream.fromPubSub(all) })
  )
)
