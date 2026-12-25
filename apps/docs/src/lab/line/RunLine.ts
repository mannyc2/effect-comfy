/** Runs the lab in the page. Its code loads with the first run. */
import { Context, Effect, Layer, Schema } from "effect"
import { Command } from "effect/ui"
import { chunk } from "../../app/chunk.ts"
import * as Bench from "../bench.ts"
import { Drawings } from "./Record.ts"
import { Seen } from "./Seen.ts"

/** What was seen, with the record as it is drawn then, where that changed it. */
const Step = Schema.Struct({ seen: Seen, drawings: Schema.optional(Drawings) })

class Lab extends Context.Service<Lab, Bench.Lab<void, typeof Step.Type, Bench.Failure>>()("docs/line/Lab") {
  static readonly layer = Layer.effect(
    Lab,
    Bench.make<void, typeof Step.Type>(
      Effect.flatMap(
        chunk(() => import("./inPage.ts")),
        ({ make }) => make
      )
    )
  )
}

export class RunLine extends Command.Service<RunLine>()("docs/RunLine", {
  success: Step,
  error: Bench.Failure,
  stream: true,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Lab,
      ({ run }) =>
        () =>
          run()
    )
  )
}

export class MoveCable extends Command.Service<MoveCable>()("docs/MoveCable", { args: { isIn: Schema.Boolean } }) {
  static readonly layer = this.toLayer(
    Effect.map(
      Lab,
      ({ move }) =>
        ({ isIn }) =>
          move(0, isIn)
    )
  )
}

export const lineLayer = Layer.mergeAll(RunLine.layer, MoveCable.layer).pipe(Layer.provide(Lab.layer))
