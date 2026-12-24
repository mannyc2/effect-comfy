/**
 * A workflow as a typed function of your app, and as a tool for an AI agent.
 *
 * `portrait` takes a prompt and gives back the images it made. The workflow
 * stays inside: which nodes there are, which of them save an image, and
 * where that image is in ComfyUI's answer. The types a caller sees are the
 * input's and the images'.
 *
 * Declared as an RPC, the same function is a tool an agent can call, with its
 * arguments described and checked by the schema the function's input has.
 *
 *   bun run example examples/src/14-workflow-as-a-function.ts "a fox in the snow"
 *   bun run example examples/src/14-workflow-as-a-function.ts mcp   # serves the tool over stdin and stdout
 *
 * It uses the node classes in `nodes.ts`, as 03-build-a-workflow does.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, Layer, Logger, Schema, Stdio } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { OpenRpc, Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { ComfyClient, ComfyRpcs, ComfySchema } from "effect-comfy"
import { Graph } from "effect-comfy/graph"
import { RpcMcp } from "effect-comfy/mcp"
import * as Nodes from "./nodes.ts"

/**
 * What the function takes. `Graph.toSchema` gives an input of a node class as
 * a schema, so `steps` has the bounds and the default the sampler's own has.
 */
export const PortraitInput = Schema.Struct({
  prompt: Schema.String.annotate({ description: "What to paint" }),
  steps: Schema.optionalKey(Graph.toSchema(Nodes.KSampler.inputs.steps)),
  upscale: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 4 })).annotate({
      description: "Also make a copy this many times larger"
    })
  )
})

/** What it gives back: the images each part of the workflow saved. */
export const Portrait = Schema.Struct({
  images: Schema.Array(ComfySchema.ImageRef),
  larger: Schema.Array(ComfySchema.ImageRef)
})

/** Paints a portrait. It fails as `Run` does. */
export const portrait = Effect.fn("portrait")(function* (input: typeof PortraitInput.Type) {
  const comfy = yield* ComfyClient.ComfyClient

  // `buildWith` returns what its function returns beside the workflow: here
  // the nodes whose images the caller wants.
  const { result, workflow } = Graph.buildWith((graph) => {
    const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "v1-5-pruned-emaonly.safetensors" })
    const sampled = graph.add(Nodes.KSampler, {
      model: checkpoint.MODEL,
      positive: graph.add(Nodes.CLIPTextEncode, { text: input.prompt, clip: checkpoint.CLIP }),
      negative: graph.add(Nodes.CLIPTextEncode, { text: "blurry, deformed", clip: checkpoint.CLIP }),
      latent_image: graph.add(Nodes.EmptyLatentImage, {}),
      steps: input.steps
    })
    const image = graph.add(Nodes.VAEDecode, { samples: sampled, vae: checkpoint.VAE })
    const saved = graph.add(Nodes.SaveImage, { images: image, filename_prefix: "portrait" })
    if (input.upscale === undefined) {
      return [saved]
    }
    const larger = graph.add(Nodes.ImageScaleBy, { image, scale_by: input.upscale, upscale_method: "bilinear" })
    return [saved, graph.add(Nodes.SaveImage, { images: larger, filename_prefix: "portrait-large" })]
  })

  const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow }))
  // `nodeId` names the node in the outputs, so no id is written by hand.
  const [images = [], larger = []] = Array.map(result, (node) =>
    ComfySchema.imagesOf(outputs, { nodeId: Graph.nodeId(node) })
  )
  return { images, larger }
})

/**
 * The function's contract. `RunErrors` are the ways a run can fail, so an
 * agent whose prompt ComfyUI refuses is told why.
 */
export const Studio = RpcGroup.make(
  Rpc.make("Portrait", { payload: PortraitInput, success: Portrait, error: ComfyRpcs.RunErrors }).annotate(
    OpenRpc.Description,
    "Paint a portrait from a description."
  )
)

const StudioLive = Studio.toLayer({ Portrait: (input) => portrait(input) })

/**
 * The function as an MCP tool. `RpcTest.makeClient` is Effect's client for a
 * group's handlers in the same process, despite its name.
 */
export const tools = RpcMcp.layer(Studio, {
  client: RpcTest.makeClient(Studio, { flatten: true, disableFatalDefects: true }),
  expose: ["Portrait"]
}).pipe(Layer.provide(StudioLive))

export const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const prompt = Array.join(args, " ")
  if (prompt === "mcp") {
    return yield* Layer.launch(
      McpServer.layerStdio({
        name: "studio",
        version: "1.0.0",
        protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
        registrations: tools
      })
    )
  }
  const { images, larger } = yield* portrait({ prompt: prompt === "" ? "an old sailor" : prompt, upscale: 2 })
  yield* Console.log(
    "Image:",
    Array.map(images, (image) => ComfySchema.filePath(image))
  )
  return yield* Console.log(
    "Larger:",
    Array.map(larger, (image) => ComfySchema.filePath(image))
  )
})

// -----------------------------------------------------------------------------
// Wiring
// -----------------------------------------------------------------------------

const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

// As an MCP server, stdout carries the protocol, so logs go to stderr.
const LogToStderr = Layer.succeed(Logger.LogToStderr, true)

if (import.meta.main) {
  program.pipe(Effect.provide([ComfyLive, NodeServices.layer, LogToStderr]), NodeRuntime.runMain)
}
