/** Runs the programs that pages show. They load with the first run, and the server they call with them. */
import { Effect, type Layer, Schema, Stream } from "effect"
import { HttpClient } from "effect/http"
import { Command } from "effect/ui"
import { chunk, DidNotLoad } from "../app/chunk.ts"
import { Output } from "./Output.ts"

/** Runs one, and hears what it does until it ends. Interrupted, it stops the program. */
export class RunProgram extends Command.Service<RunProgram>()("docs/RunProgram", {
  args: {
    id: Schema.String,
    /** What someone put in the place of values in the code, by `keyOf`. */
    values: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite]))
  },
  success: Output,
  error: DidNotLoad,
  stream: true,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ id, values }) =>
          Stream.unwrap(
            Effect.map(
              chunk(() => import("./inPage.ts")),
              ({ run }) => run(id, values)
            )
          ).pipe(Stream.provideService(HttpClient.HttpClient, client))
    )
  )
}

export const programsLayer: Layer.Layer<
  Layer.Success<typeof RunProgram.layer>,
  never,
  HttpClient.HttpClient
> = RunProgram.layer
