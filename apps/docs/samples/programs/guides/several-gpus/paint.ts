import { Effect, FileSystem, Predicate, Schedule } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { type Model, picture } from "./workflow.ts"

/** Has one of the servers make a picture, and saves it here. */
export const paint = Effect.fn(
  function* (name: string, text: string, model?: Model) {
    const comfy = yield* ComfyClient.ComfyClient
    const fs = yield* FileSystem.FileSystem
    const workflow = picture(name, text, model)

    const outputs = yield* ComfySchema.outputsOf(
      comfy("Run", { workflow })
    )
    for (const image of ComfySchema.imagesOf(outputs)) {
      const bytes = yield* comfy("GetImage", image)
      yield* fs.writeFile(image.filename, bytes)
    }
  },
  Effect.retry({
    while: (error) =>
      Predicate.isTagged(error, "ComfyRequestError") &&
      ComfyError.isTransient(error),
    schedule: Schedule.spaced("1 second"),
    times: 10
  })
)
