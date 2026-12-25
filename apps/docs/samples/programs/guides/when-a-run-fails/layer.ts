// @name storm.ts
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Layer, Stream } from "effect"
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

const Again = ComfyClient.layerReplacing((comfy) => ({
  Run: (payload) => {
    const free = comfy("FreeMemory", {
      unloadModels: true,
      freeMemory: true
    })
    const second = comfy("Run", { ...payload, promptId: undefined })
    return comfy("Run", payload).pipe(
      Stream.catchTag("RunFailed", (error) =>
        ComfyError.isOutOfMemory(error)
          ? Stream.unwrap(Effect.as(free, second))
          : Stream.fail(error)
      )
    )
  }
}))

const program = picture("sd_xl_base_1.0.safetensors", 1920)

program.pipe(
  Effect.provide(Again.pipe(Layer.provide(Comfy))),
  NodeRuntime.runMain
)
