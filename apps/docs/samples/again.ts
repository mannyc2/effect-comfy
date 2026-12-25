import { Effect, Predicate, Schedule } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { workflow } from "./workflow.ts"

const run = (promptId: ComfySchema.PromptId) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow, promptId }))
    return yield* Effect.forEach(ComfySchema.imagesOf(outputs), (image) => comfy("GetImage", image))
  })
type Failure = Effect.Error<ReturnType<typeof run>>
const isLost = (error: Failure) => Predicate.isTagged(error, "ComfyRequestError") && ComfyError.isTransient(error)
const everySecond = Schedule.upTo(Schedule.spaced("1 second"), { duration: "10 minutes" })

// prettier-ignore
// ---cut---
const picture = (id: ComfySchema.PromptId) =>
  run(id).pipe(
    Effect.retry({
      while: (error) => isLost(error),
      schedule: everySecond
    })
  )
// ---cut-after---

export { picture }
