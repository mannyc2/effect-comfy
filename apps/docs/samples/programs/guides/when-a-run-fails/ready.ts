// @name storm.ts
// @away 127.0.0.1:8188 0 2600
import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import {
  ComfyClient,
  ComfyLifecycle,
  ComfySchema
} from "effect-comfy"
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

const program = Effect.gen(function* () {
  yield* Console.log("waiting for ComfyUI")
  yield* ComfyLifecycle.waitUntilReady({ timeout: "2 minutes" })
  yield* Console.log("it answers")
  yield* picture("sd_xl_base_1.0.safetensors", 1024)
})

program.pipe(Effect.provide(Comfy), NodeRuntime.runMain)
