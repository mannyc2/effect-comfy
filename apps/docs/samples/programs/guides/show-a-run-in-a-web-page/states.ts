import { Effect, Schema, Stream } from "effect"
import { Sse } from "effect/encoding"
import { PromptState, RunSse } from "effect-comfy"

const json = <S extends Schema.Top>(schema: S) =>
  Schema.decodeEffect(
    Schema.fromJsonString(Schema.toCodecJson(schema))
  )
const readState = json(PromptState.PromptState)
const readError = json(RunSse.RunError)

/** How a run goes, from the response that tells it. */
export const statesOf = (response: Response) =>
  Stream.fromReadableStream({
    evaluate: () => response.body ?? new ReadableStream(),
    onError: (error) => error
  }).pipe(
    Stream.decodeText(),
    Stream.pipeThroughChannel(Sse.decode()),
    Stream.mapEffect(({ data, event }) =>
      event === "error"
        ? Effect.flatMap(readError(data), (error) => Effect.fail(error))
        : readState(data)
    ),
    Stream.toAsyncIterable
  )
