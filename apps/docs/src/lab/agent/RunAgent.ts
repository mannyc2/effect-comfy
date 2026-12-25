/** Runs the lab in the page. Its code loads with the first question. */
import { Effect, Schema, Stream } from "effect"
import { Command } from "effect/ui"
import { chunk, DidNotLoad } from "../../app/chunk.ts"
import { Seen } from "./Seen.ts"
import { Param, WishId } from "./wishes.ts"

export class RunAgent extends Command.Service<RunAgent>()("docs/RunAgent", {
  args: { wish: WishId, picked: Schema.Array(Param) },
  success: Seen,
  error: DidNotLoad,
  stream: true,
  mode: "switch"
}) {
  static readonly layer = this.toLayer((ask) =>
    Stream.unwrap(
      Effect.flatMap(
        chunk(() => import("./inPage.ts")),
        ({ make }) => Effect.map(make, ({ run }) => run(ask))
      )
    )
  )
}
