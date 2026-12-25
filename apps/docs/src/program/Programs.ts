/** Runs the programs that pages show. They load with the first run, and the server they call with them. */
import { Effect, type Layer, Schema, Stream } from "effect"
import { HttpClient } from "effect/http"
import { Command } from "effect/ui"
import { Output } from "./Output.ts"

/** Runs one, and hears what it does until it ends. Interrupted, it stops the program. */
export class RunProgram extends Command.Service<RunProgram>()("docs/RunProgram", {
  args: {
    id: Schema.String,
    /** What someone put in the place of values in the code, by `keyOf`. */
    values: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite])),
    /** What they typed after the program's name. */
    args: Schema.optional(Schema.String)
  },
  success: Output,
  stream: true,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (client) =>
        ({ args, id, values }) =>
          Stream.unwrap(
            Effect.map(
              Effect.promise(() => import("./inPage.ts")),
              ({ run }) => run(id, { args, values })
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
