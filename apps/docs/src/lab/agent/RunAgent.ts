/** Runs the lab in the page. Its code loads with the first question. */
import { Context, Effect, Layer, Schema, Stream } from "effect"
import { Command } from "effect/ui"
import { once } from "../../app/once.ts"
import type * as Agent from "./lab.ts"
import { Seen } from "./Seen.ts"
import { Param, WishId } from "./wishes.ts"

class Lab extends Context.Service<Lab, Agent.Lab>()("docs/agent/Lab") {
  static readonly layer = Layer.effect(
    Lab,
    Effect.gen(function* () {
      const lab = yield* once(
        Effect.flatMap(
          Effect.promise(() => import("./inPage.ts")),
          ({ make }) => make
        )
      )
      return Lab.of({ run: (ask) => Stream.unwrap(Effect.map(lab, ({ run }) => run(ask))) })
    })
  )
}

export class RunAgent extends Command.Service<RunAgent>()("docs/RunAgent", {
  args: { wish: WishId, picked: Schema.Array(Param) },
  success: Seen,
  stream: true,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Lab,
      ({ run }) =>
        (ask) =>
          run(ask)
    )
  ).pipe(Layer.provide(Lab.layer))
}
