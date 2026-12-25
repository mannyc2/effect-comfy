/** Runs the tests in the page. Their code loads with the first run. */
import { Effect, Stream } from "effect"
import { Command } from "effect/ui"
import { chunk, DidNotLoad } from "../../app/chunk.ts"
import { Tried, Way } from "./Tried.ts"

export class RunCuts extends Command.Service<RunCuts>()("docs/RunCuts", {
  args: { way: Way },
  success: Tried,
  error: DidNotLoad,
  stream: true,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(({ way }) =>
    Stream.unwrap(
      Effect.map(
        chunk(() => import("./lab.ts")),
        ({ run }) => run(way)
      )
    )
  )
}
