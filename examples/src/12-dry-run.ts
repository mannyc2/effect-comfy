/**
 * A dry run of your app: the same code, with no GPU working.
 *
 * `makeCovers` paints a cover for each title. Run for real, it queues its
 * workflows on ComfyUI. Run with `DRY_RUN=true`, it talks to
 * `DryRun.layerFromClient` instead, which reads the server's node classes
 * and models once, then checks each workflow as ComfyUI would and runs it to
 * a made-up image: a workflow ComfyUI would refuse (a model the server does
 * not have, a size out of range) fails the same way, and nothing is queued
 * on the server. At the end the dry run says what it checked.
 *
 *   DRY_RUN=true bun run example examples/src/12-dry-run.ts "Night Drive" "Low Tide"
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, Layer, Option, Stdio } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { DryRun } from "effect-comfy/testing"
import type { ApiWorkflow } from "effect-comfy/workflow"

// The model the app was written for. A dry run tells whether the server has it.
const checkpoint = "v1-5-pruned-emaonly.safetensors"

const cover = (title: string, size: number): ApiWorkflow.ApiWorkflow => ({
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: checkpoint } },
  "6": { class_type: "CLIPTextEncode", inputs: { text: `album cover for "${title}"`, clip: ["4", 1] } },
  "7": { class_type: "CLIPTextEncode", inputs: { text: "blurry", clip: ["4", 1] } },
  "5": { class_type: "EmptyLatentImage", inputs: { width: size, height: size, batch_size: 1 } },
  "3": {
    class_type: "KSampler",
    inputs: {
      seed: 7,
      steps: 20,
      cfg: 7,
      sampler_name: "euler",
      scheduler: "normal",
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      negative: ["7", 0],
      latent_image: ["5", 0]
    }
  },
  "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
  "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "covers/cover" } }
})

/**
 * Paints a square cover, `size` pixels a side, for each title, and returns
 * the images ComfyUI saved. Exported so the example's test runs it.
 */
export const makeCovers = Effect.fnUntraced(function* (options: {
  readonly titles: ReadonlyArray<string>
  readonly size: number
}) {
  const comfy = yield* ComfyClient.ComfyClient
  const images = yield* Effect.forEach(options.titles, (title) =>
    Effect.map(ComfySchema.outputsOf(comfy("Run", { workflow: cover(title, options.size) })), (outputs) =>
      ComfySchema.imagesOf(outputs)
    )
  )
  // The app's code never needs the dry run; when it is there, it can report.
  const dryRun = yield* Effect.serviceOption(DryRun.DryRun)
  if (Option.isSome(dryRun)) {
    const queued = yield* dryRun.value.queued
    yield* Console.log(`Dry run: ${queued.length} workflow(s) passed ComfyUI's checks; none was queued.`)
  }
  return Array.flatten(images)
})

export const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const titles = Array.isReadonlyArrayNonEmpty(args) ? args : ["Night Drive"]
  const images = yield* makeCovers({ titles, size: 512 })
  yield* Effect.forEach(images, (image) => Console.log(`${image.subfolder}/${image.filename}`))
}).pipe(
  Effect.catchTag("PromptValidationError", (error) =>
    Console.error(`ComfyUI would refuse the workflow: ${ComfyError.formatValidationError(error)}`)
  )
)

// -----------------------------------------------------------------------------
// Wiring: the dry run is a choice of layer, made once, here.
// -----------------------------------------------------------------------------

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

// With `DRY_RUN=true`, the real client is only read from, once.
const Comfy = Layer.unwrap(
  Effect.map(Config.Boolean("DRY_RUN").pipe(Config.withDefault(false)), (dryRun) =>
    dryRun ? DryRun.layerFromClient.pipe(Layer.provide(ComfyLive)) : ComfyLive
  )
)

if (import.meta.main) {
  program.pipe(Effect.provide([Comfy, NodeServices.layer]), NodeRuntime.runMain)
}
