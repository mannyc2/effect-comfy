/** Has what draws load, and read a workflow, before someone asks for its picture: some 2 MB of code and typefaces. */
import { Effect, Schema } from "effect"
import { Command } from "effect/ui"
import { Drawer } from "../export/Drawer.ts"

export class Wake extends Command.Service<Wake>()("docs/picture/Wake", { args: { editor: Schema.Unknown } }) {
  static readonly layer = this.toLayer(
    Effect.map(
      Drawer,
      ({ Classes }) =>
        ({ editor }) =>
          Effect.ignore(Classes({ editor }))
    )
  )
}
