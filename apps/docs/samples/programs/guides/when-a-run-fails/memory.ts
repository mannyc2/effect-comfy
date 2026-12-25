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

const large = picture("sd_xl_base_1.0.safetensors", 1920)

const program = large.pipe(
  Effect.catchTag("RunFailed", (error) =>
    Effect.gen(function* () {
      yield* Console.error(error.classType, "says:", error.message)
      if (!ComfyError.isOutOfMemory(error)) {
        return yield* error
      }
      const comfy = yield* ComfyClient.ComfyClient
      yield* comfy("FreeMemory", {
        unloadModels: true,
        freeMemory: true
      })
      return yield* large
    })
  )
)

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
