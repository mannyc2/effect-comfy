/**
 * Generate an image: the quickstart.
 *
 * Connects to ComfyUI, picks a checkpoint the server has, queues ComfyUI's
 * default text-to-image workflow, prints its progress as it runs, and saves
 * the images it made. Pressing Ctrl-C stops the prompt in ComfyUI too.
 *
 *   bun run example examples/src/01-generate-an-image.ts
 *
 * Set `COMFYUI_URL` when ComfyUI is not at http://127.0.0.1:8188.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Config, Console, Effect, FileSystem, Layer, Option, Path, Record, Result, Schema, Stream } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"
import type { ApiWorkflow } from "effect-comfy/workflow"

// ComfyUI's default text-to-image workflow in the API format, which is what
// "Export (API)" in ComfyUI's menu writes. Each key is a node id; an input
// linked to another node's output is `[nodeId, outputSlot]`.
const textToImage = (options: { readonly checkpoint: string; readonly prompt: string }): ApiWorkflow.ApiWorkflow => ({
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: options.checkpoint } },
  "6": { class_type: "CLIPTextEncode", inputs: { text: options.prompt, clip: ["4", 1] } },
  "7": { class_type: "CLIPTextEncode", inputs: { text: "blurry, low quality", clip: ["4", 1] } },
  "5": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
  "3": {
    class_type: "KSampler",
    inputs: {
      seed: 42,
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
  "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "effect-comfy" } }
})

/** The server has no checkpoint to load, so there is nothing to run. */
export class NoCheckpoint extends Schema.TaggedError<NoCheckpoint, { readonly brand: unique symbol }>()(
  "NoCheckpoint",
  {}
) {
  override get message() {
    return "ComfyUI has no checkpoints. Put a model in ComfyUI's models/checkpoints folder and try again."
  }
}

// One line per event. `RunEvent.match` is exhaustive: a new kind of event in
// a later version of effect-comfy is a compile error here, not a silent gap.
const describe = ComfySchema.RunEvent.match({
  Queued: ({ number }) => `queued as #${number}`,
  Started: () => "started",
  Cached: ({ nodes }) => `reused ${nodes.length} cached node(s)`,
  Executing: ({ node }) => `running node ${node}`,
  Progress: ({ value, max }) => `  ${value}/${max}`,
  Preview: ({ node }) => `preview from node ${node}`,
  Executed: ({ node }) => `node ${node} finished`,
  Succeeded: () => "done"
})

// What a finished prompt produced, by node id. Each node reports lists keyed
// by kind (`images`, `text`, ...); an image is an `ImageRef` that `GetImage`
// downloads. Anything that does not decode as one is skipped.
const decodeImage = Schema.decodeUnknownOption(ComfySchema.ImageRef)
const imagesIn = (outputs: Readonly<Record<string, ComfySchema.NodeOutput>>) =>
  Array.getSomes(
    Array.map(
      Array.flatMap(Record.values(outputs), (output) => output["images"] ?? []),
      (image) => decodeImage(image)
    )
  )

/**
 * Generates an image from `prompt` and saves it in `outDir`, returning the
 * paths it wrote. Exported so the examples' tests run it against a fake
 * ComfyUI.
 */
export const generateImage = Effect.fnUntraced(function* (options: {
  readonly prompt: string
  readonly outDir: string
}) {
  // The client is one function: the procedure's name, then its payload. The
  // types follow the name, so `ListModels` needs `{ folder }` and succeeds
  // with the file names.
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  // Ask the server what it has rather than hard-coding a model file name.
  const checkpoint = yield* Effect.fromOption(Array.head(yield* comfy("ListModels", { folder: "checkpoints" }))).pipe(
    Effect.mapError(() => new NoCheckpoint())
  )
  yield* Console.log(`Using ${checkpoint}`)

  // Choosing the prompt id up front, rather than reading it from the `Queued`
  // event, means it is known before anything is sent: it makes the queueing
  // safe to retry, and lets the interrupt below name the prompt.
  const random = yield* SecureRandom.SecureRandom
  const promptId = ComfySchema.NewPromptId.make(yield* random.uuidV4())

  // `Run` queues the workflow and streams its events until it succeeds, or
  // fails with `RunFailed` (a node raised) or `RunInterrupted`. The last
  // event is `Succeeded`, with every output node's results.
  const outputs = yield* comfy("Run", { workflow: textToImage({ checkpoint, prompt: options.prompt }), promptId }).pipe(
    Stream.tap((event) => Console.log(describe(event))),
    Stream.filterMap((event) =>
      ComfySchema.RunEvent.guards.Succeeded(event) ? Result.succeed(event.outputs) : Result.failVoid
    ),
    Stream.runHead,
    // Ending the stream early (Ctrl-C, a timeout, a failure elsewhere) stops
    // following the prompt but does not stop ComfyUI. Interrupt it there too.
    Effect.onInterrupt(() => Effect.ignore(comfy("Interrupt", { promptId })))
  )

  // Download each image and write it to disk.
  yield* fs.makeDirectory(options.outDir, { recursive: true })
  const images = Option.match(outputs, { onNone: () => [], onSome: (found) => imagesIn(found) })
  return yield* Effect.forEach(images, (image) =>
    Effect.gen(function* () {
      const file = path.join(options.outDir, image.filename)
      yield* fs.writeFile(file, yield* comfy("GetImage", image))
      yield* Console.log(`Saved ${file}`)
      return file
    })
  )
})

// The errors a reader can act on get a plain explanation. Everything else
// (ComfyUI unreachable, a bug) is left for `runMain` to report.
export const program = generateImage({ prompt: "a lighthouse on a cliff at dawn, oil painting", outDir: "out" }).pipe(
  Effect.catchTags({
    NoCheckpoint: (error) => Console.error(error.message),
    PromptValidationError: (error) =>
      // ComfyUI checked the workflow before queueing it. `nodeErrors` says
      // which node and input it rejected, such as a model it does not have.
      Console.error(`ComfyUI rejected the workflow (${error.errorType}):`, error.nodeErrors),
    RunFailed: (error) =>
      Console.error(`Node ${error.nodeId ?? "?"} (${error.nodeType ?? "?"}) failed: ${error.message}`)
  })
)

// -----------------------------------------------------------------------------
// Wiring: everything above needs only services. This picks real ones.
// -----------------------------------------------------------------------------

// `ComfyClient.layer` talks to ComfyUI over HTTP and a WebSocket. It needs an
// `HttpClient` and a `WebSocketConstructor`, so it runs on any platform that
// provides them; these are Node's (they work under Bun too).
const ComfyLive = Layer.unwrap(
  Effect.map(Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))), (baseUrl) =>
    ComfyClient.layer({ baseUrl })
  )
).pipe(Layer.provide([FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor]))

if (import.meta.main) {
  program.pipe(Effect.provide([ComfyLive, NodeServices.layer, SecureRandom.layerWebCrypto]), NodeRuntime.runMain)
}
