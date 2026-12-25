import { Array, Effect, Predicate, Schedule } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { picture, type Wanted } from "./workflow.ts"

/** Paints a picture, and gives you its bytes. */
export const paint = Effect.fn(
  function* (wanted: Wanted) {
    const comfy = yield* ComfyClient.ComfyClient
    const { workflow } = picture(wanted)
    const outputs = yield* ComfySchema.outputsOf(
      comfy("Run", { workflow })
    )
    const image = yield* Effect.fromOption(
      Array.head(ComfySchema.imagesOf(outputs))
    )
    return yield* comfy("GetImage", image)
  },
  Effect.timeout("10 minutes"),
  Effect.retry({
    while: (error) =>
      Predicate.isTagged(error, "RunFailed") &&
      ComfyError.isOutOfMemory(error),
    schedule: Schedule.spaced("1 minute"),
    times: 5
  })
)
