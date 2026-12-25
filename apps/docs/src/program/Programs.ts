/** Runs the programs that pages show. They load with the first run, and the server they call with them. */
import { Effect, Layer, PubSub, Schema, Stream } from "effect"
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
    args: Schema.optional(Schema.String),
    /** The button of its web page that they pressed, for a run that goes on as they do. */
    pressed: Schema.optional(Schema.String)
  },
  success: Output,
  stream: true,
  mode: "switch"
}) {}

const Press = { id: Schema.String, button: Schema.String }

/** Presses a button of the web page that a program is, while that runs. */
export class PressInPage extends Command.Service<PressInPage>()("docs/PressInPage", { args: Press }) {}

const layer = Layer.unwrap(
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const presses = yield* PubSub.unbounded<{ readonly id: string; readonly button: string }>()
    const pressesOf = (id: string) =>
      Stream.fromPubSub(presses).pipe(
        Stream.filter((press) => press.id === id),
        Stream.map(({ button }) => button)
      )
    return Layer.mergeAll(
      RunProgram.toLayer(({ id, ...changes }) =>
        Stream.unwrap(
          Effect.map(
            Effect.promise(() => import("./inPage.ts")),
            ({ run }) => run(id, { ...changes, presses: pressesOf(id) })
          )
        ).pipe(Stream.provideService(HttpClient.HttpClient, client))
      ),
      PressInPage.toLayer((press) => Effect.asVoid(PubSub.publish(presses, press)))
    )
  })
)

export const programsLayer: Layer.Layer<
  Layer.Success<typeof layer>,
  never,
  HttpClient.HttpClient
> = layer
