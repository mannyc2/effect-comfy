/** Runs the programs that pages show. They load with the first run, and the server they call with them. */
import { Effect, Layer, PubSub, Schema, Stream } from "effect"
import { HttpClient } from "effect/http"
import { Command } from "effect/ui"
import { chunk, DidNotLoad } from "../app/chunk.ts"
import { Output } from "./Output.ts"

/** Runs one, and hears what it does until it ends. Interrupted, it stops the program. */
export class RunProgram extends Command.Service<RunProgram>()("docs/RunProgram", {
  args: {
    id: Schema.String,
    /** What someone put in the place of values in the code, by `keyOf`. */
    values: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite])),
    /** What they typed into its web page, and the button there that they started it with, if they did. */
    visit: Schema.optional(Schema.Struct({ words: Schema.String, pressed: Schema.optional(Schema.String) }))
  },
  success: Output,
  error: DidNotLoad,
  stream: true,
  mode: "switch"
}) {}

/** Presses a button in the web page of a program that runs. */
export class PressInPage extends Command.Service<PressInPage>()("docs/PressInPage", {
  args: { id: Schema.String, button: Schema.String }
}) {}

const layer = Layer.unwrap(
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const presses = yield* PubSub.unbounded<{ readonly id: string; readonly button: string }>()
    const pressesIn = (id: string) =>
      Stream.fromPubSub(presses).pipe(
        Stream.filter((press) => press.id === id),
        Stream.map(({ button }) => button)
      )
    return Layer.mergeAll(
      RunProgram.toLayer(({ id, values, visit }) =>
        Stream.unwrap(
          Effect.map(
            chunk(() => import("./inPage.ts")),
            ({ run }) => run(id, values, { ...visit, presses: pressesIn(id) })
          )
        ).pipe(Stream.provideService(HttpClient.HttpClient, client))
      ),
      PressInPage.toLayer((press) => Effect.asVoid(PubSub.publish(presses, press)))
    )
  })
)

export const programsLayer: Layer.Layer<Layer.Success<typeof layer>, never, HttpClient.HttpClient> = layer
