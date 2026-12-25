// @name storm.ts
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { Comfy } from "./comfy.ts"
import { lighthouse } from "./workflow.ts"

const picture = Effect.fn(function* (model: string, size: number) {
  const comfy = yield* ComfyClient.ComfyClient
  const workflow = lighthouse(model, size)
  const outputs = yield* ComfySchema.outputsOf(
    comfy("Run", { workflow })
  )
  const [image] = ComfySchema.imagesOf(outputs)
  yield* Console.log("made", image?.filename)
})

const program = picture("sd_xl_base.safetensors", 1024).pipe(
  Effect.catchTag("PromptValidationError", (error) =>
    Effect.forEach(
      ComfyError.invalidChoices(error),
      ({ choices = [], value }) =>
        Console.error(value, "is none of", choices)
    )
  )
)

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
