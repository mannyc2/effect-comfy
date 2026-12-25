/** Runs the lab in the page. Its code loads with the first run. */
import { Context, Effect, Layer, Schema } from "effect"
import { Command } from "effect/ui"
import { chunk } from "../../app/chunk.ts"
import * as Bench from "../bench.ts"
import { Router, Seen } from "./Seen.ts"

class Lab extends Context.Service<Lab, Bench.Lab<Router, Seen, Bench.Failure>>()("docs/pool/Lab") {
  static readonly layer = Layer.effect(
    Lab,
    Bench.make<Router, Seen>(
      Effect.flatMap(
        chunk(() => import("./inPage.ts")),
        ({ make }) => make
      )
    )
  )
}

export class RunPool extends Command.Service<RunPool>()("docs/RunPool", {
  args: { router: Router },
  success: Seen,
  error: Bench.Failure,
  stream: true,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Lab,
      ({ run }) =>
        ({ router }) =>
          run(router)
    )
  )
}

export class MovePoolCable extends Command.Service<MovePoolCable>()("docs/MovePoolCable", {
  args: { server: Schema.Int, isIn: Schema.Boolean }
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Lab,
      ({ move }) =>
        ({ isIn, server }) =>
          move(server, isIn)
    )
  )
}

export const poolLayer = Layer.mergeAll(RunPool.layer, MovePoolCable.layer).pipe(Layer.provide(Lab.layer))
