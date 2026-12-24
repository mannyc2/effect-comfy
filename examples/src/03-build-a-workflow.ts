/**
 * Build a workflow in TypeScript with `Graph.build`, checked by the compiler.
 *
 * `codegen.ts` reads your server's node classes and writes them as a
 * TypeScript module (here `nodes.ts`). `Graph.build` then adds nodes and
 * links them, and the compiler checks every link's type, every fixed choice
 * and every required input, with each class's description and each input's
 * tooltip on hover. The result is an ordinary API-format workflow.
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
}) =>
  Graph.build((graph) => {
    // `add` returns the node's outputs by name: the loader's are `MODEL`,
    // `CLIP` and `VAE`.
    const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: options.checkpoint })

    // A node with one output can be passed as that output. The `title`
    // becomes the node's `_meta.title`, which is how ComfyUI's editor shows
    // it and how a template names its inputs (`Positive.text`).
    const positive = graph.add(
      Nodes.CLIPTextEncode,
      { text: options.prompt, clip: checkpoint.CLIP },
      { title: "Positive" }
    )
    const negative = graph.add(
      Nodes.CLIPTextEncode,
      { text: "blurry, deformed", clip: checkpoint.CLIP },
      { title: "Negative" }
    )

    // Inputs left out get their defaults: 512x512, one image.
    const latent = graph.add(Nodes.EmptyLatentImage, {})

    const sampled = graph.add(Nodes.KSampler, {
      model: checkpoint.MODEL,
      positive,
      negative,
      latent_image: latent,
      seed: options.seed,
      // A fixed choice list is a union type: "euler" | "euler_ancestral" | ...
      sampler_name: "euler_ancestral"
    })
    const image = graph.add(Nodes.VAEDecode, { samples: sampled, vae: checkpoint.VAE })
    graph.add(Nodes.SaveImage, { images: image, filename_prefix: "portrait" })

    // The graph is code, so parts of it can be optional.
    if (options.upscale !== undefined) {
      const bigger = graph.add(Nodes.ImageScaleBy, { image, scale_by: options.upscale, upscale_method: "bilinear" })
      graph.add(Nodes.SaveImage, { images: bigger, filename_prefix: "portrait-large" })
    }

    // Each of these is a compile error:
    //
    //   graph.add(Nodes.VAEDecode, { samples: positive, vae: checkpoint.VAE })
    //     Type '"CONDITIONING"' is not assignable to type '"LATENT"'.
    //   graph.add(Nodes.KSampler, { ..., sampler_name: "eulr" })
    //     Type '"eulr"' is not assignable to type '"dpmpp_2m" | "euler" | ...'. Did you mean '"euler"'?
    //   graph.add(Nodes.CLIPTextEncode, { clip: checkpoint.CLIP })
    //     Property 'text' is missing ...
    //
    // What the types cannot know (a number outside its range, a model file
    // the server does not have) the server checks, below.
  })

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
