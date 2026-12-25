import { Effect } from "effect"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { workflow } from "../workflow.ts"

export const paint = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const run = comfy("Run", { workflow })
  const images = ComfySchema.imagesOf(
    yield* ComfySchema.outputsOf(run)
  )
  return yield* Effect.forEach(images, (image) =>
    comfy("GetImage", image)
  )
})
