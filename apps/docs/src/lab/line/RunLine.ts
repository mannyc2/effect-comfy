/** Runs the lab in the page. It loads with the first run, and one is enough for a visit. */
import { Context, Effect, Layer, Schema, Stream } from "effect"
import { Command } from "effect/ui"
import { once } from "../../app/once.ts"
import { Drawings } from "./Record.ts"
import { Seen } from "./Seen.ts"
import type { InPage } from "./inPage.ts"

class Lab extends Context.Service<Lab, { readonly loaded: Effect.Effect<InPage> }>()("docs/line/Lab") {
  static readonly layer = Layer.effect(
    Lab,
    Effect.gen(function* () {
      const loaded = yield* once(
        Effect.flatMap(
          Effect.promise(() => import("./inPage.ts")),
          ({ make }) => make
        )
      )
      return Lab.of({ loaded })
    })
  )
}

/** What was seen, with the record as it is drawn then, where that changed it. */
const Step = Schema.Struct({ seen: Seen, drawings: Schema.optional(Drawings) })

export class RunLine extends Command.Service<RunLine>()("docs/RunLine", {
  success: Step,
  stream: true,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Lab,
      ({ loaded }) =>
        () =>
          Stream.unwrap(Effect.map(loaded, ({ run }) => run))
    )
  )
}

export class MoveCable extends Command.Service<MoveCable>()("docs/MoveCable", { args: { isIn: Schema.Boolean } }) {
  static readonly layer = this.toLayer(
    Effect.map(
      Lab,
      ({ loaded }) =>
        ({ isIn }) =>
          Effect.flatMap(loaded, ({ plug, pull }) => (isIn ? plug : pull))
    )
  )
}

export const lineLayer = Layer.mergeAll(RunLine.layer, MoveCable.layer).pipe(Layer.provide(Lab.layer))
