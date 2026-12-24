/**
 * Write a workflow in TypeScript, checked by the compiler.
 *
 * `codegen.ts` reads your server's node classes and writes them as a
 * TypeScript module (here `nodes.ts`), with a function for each. Calling one
 * makes a node, whose outputs are the inputs of the next call, and
 * `Graph.compile` makes a workflow of them. The compiler checks every link's
 * type, every fixed choice and every required input, with each class's
 * description and each input's tooltip on hover. The result is an ordinary
 * API-format workflow.
 *
 *   bun run example examples/src/codegen.ts examples/src/nodes.ts
 *   bun run example examples/src/03-build-a-workflow.ts
 *
 * The `nodes.ts` beside this file was generated from the fake ComfyUI that
 * effect-comfy's tests run against, so CI can check it; generate your own
 * from your server, custom nodes included.
 */
import { NodeRuntime, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, Layer, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

/**
 * Text to image, then the same image upscaled. A workflow is a function of
 * what changes between runs, so its parameters are plain TypeScript.
 */
export const portrait = (options: {
  readonly checkpoint: string
  readonly prompt: string
  readonly seed: number
  readonly upscale?: number
}) => {
  // A node's outputs come in ComfyUI's order, or by name: `checkpoint.CLIP`.
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({ ckpt_name: options.checkpoint })

  const sampled = Nodes.KSampler({
    model,
    // The second argument is the node's title, which is how ComfyUI's editor
    // shows it and how a template names its inputs (`Positive.text`).
    positive: Nodes.CLIPTextEncode({ text: options.prompt, clip }, "Positive"),
    negative: Nodes.CLIPTextEncode({ text: "blurry, deformed", clip }, "Negative"),
    // Inputs left out get their defaults: 512x512, one image.
    latent_image: Nodes.EmptyLatentImage(),
    seed: options.seed,
    // A fixed choice list is a union type: "euler" | "euler_ancestral" | ...
    sampler_name: "euler_ancestral"
  })
  // A node with one output can be passed as that output.
  const image = Nodes.VAEDecode({ samples: sampled, vae })

  // Each of these is a compile error:
  //
  //   Nodes.VAEDecode({ samples: clip, vae })
  //     Type '"CLIP"' is not assignable to type '"LATENT"'.
  //   Nodes.KSampler({ ..., sampler_name: "eulr" })
  //     Type '"eulr"' is not assignable to type '"dpmpp_2m" | "euler" | ...'. Did you mean '"euler"'?
  //   Nodes.CLIPTextEncode({ clip })
  //     Property 'text' is missing ...
  //
  // What the types cannot know (a number outside its range, a model file
  // the server does not have) the server checks, below.

  // The workflow has the nodes given here and every node they read from, so
  // each node that saves something goes here: one that does not is left out.
  // `undefined` leaves one out on purpose.
  const { workflow } = Graph.compile({
    saved: Nodes.SaveImage({ images: image, filename_prefix: "portrait" }),
    larger:
      options.upscale === undefined
        ? undefined
        : Nodes.SaveImage({
            images: Nodes.ImageScaleBy({ image, scale_by: options.upscale, upscale_method: "bilinear" }),
            filename_prefix: "portrait-large"
          })
  })
  return workflow
}

export const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const [checkpoint] = yield* comfy("ListModels", { folder: "checkpoints" })
  if (checkpoint === undefined) {
    return yield* Console.error("ComfyUI has no checkpoints. Put one in its models/checkpoints folder.")
  }
  const workflow = portrait({ checkpoint, prompt: "portrait of an old sailor, oil on canvas", seed: 7, upscale: 1.5 })

  // Optional: check the workflow against the server without queueing it.
  // `DescribeTemplate` reports every problem at once (a value out of range, a
  // file the server lacks, a class it does not have), and lists the inputs
  // that can be set when it runs as a template.
  const description = yield* comfy("DescribeTemplate", {
    source: ComfySchema.TemplateSource.cases.Inline.make({ workflow })
  })
  yield* Console.log(
    "Output nodes:",
    Array.map(description.outputs, (output) => output.title ?? output.nodeId)
  )

  // Then run it as any other workflow.
  return yield* comfy("Run", { workflow }).pipe(
    Stream.runForEach((event) =>
      ComfySchema.RunEvent.guards.Executed(event) ? Console.log(`node ${event.nodeId}:`, event.output) : Effect.void
    )
  )
}).pipe(
  Effect.catchTags({
    TemplateInvalid: (error) => Console.error(error.message),
    PromptValidationError: (error) =>
      Console.error(`ComfyUI rejected the workflow: ${ComfyError.formatValidationError(error)}`),
    RunFailed: (error) => Console.error(`Node ${error.nodeId ?? "?"} failed: ${error.message}`)
  })
)

// -----------------------------------------------------------------------------
// Wiring
// -----------------------------------------------------------------------------

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

if (import.meta.main) {
  program.pipe(Effect.provide(ComfyLive), NodeRuntime.runMain)
}
