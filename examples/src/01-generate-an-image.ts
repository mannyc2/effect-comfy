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
import { Array, Config, Console, Effect, FileSystem, Layer, Path, Record, Schema, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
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
  Queued: ({ queueNumber }) => `queued as #${queueNumber}`,
  Started: () => "started",
  Cached: ({ nodes }) => `reused ${nodes.length} cached node(s)`,
  Executing: ({ nodeId }) => `running node ${nodeId}`,
  Progress: ({ value, max }) => `  ${value}/${max}`,
  // ComfyUI reports every node that has started: running, finished or failed.
  ProgressState: ({ nodes }) => {
    const started = Record.values(nodes)
    return `  ${Array.countBy(started, (node) => node.state === "finished")} of ${started.length} started node(s) finished`
  },
  Preview: ({ nodeId }) => `preview from node ${nodeId}`,
  Executed: ({ nodeId }) => `node ${nodeId} finished`,
  Succeeded: () => "done"
})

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

  // `Run` queues the workflow and streams its events until it succeeds, or
  // fails with `RunFailed` (a node raised) or `RunInterrupted`. The last
  // event is `Succeeded`, with every output node's results, and `outputsOf`
  // runs the stream to it. Stopping the stream early (Ctrl-C, a timeout, a
  // failure elsewhere) takes the prompt off ComfyUI's queue, or interrupts it
  // if it is already running.
  const events = Stream.tap(comfy("Run", { workflow: textToImage({ checkpoint, prompt: options.prompt }) }), (event) =>
    Console.log(describe(event))
  )
  const outputs = yield* ComfySchema.outputsOf(events)

  // The outputs are by node id, each a list per kind (`images`, `text`, ...).
  // `imagesOf` picks out the images, which `GetImage` downloads.
  return yield* Effect.forEach(ComfySchema.imagesOf(outputs), (image) =>
    Effect.gen(function* () {
      // ComfyUI names the file, and the folder it is in when the workflow
      // names one: two images can share a name and not a folder. Joined to
      // `/` first, a `..` in either (`../x.png`) is still saved in `outDir`.
      const file = path.join(options.outDir, path.join("/", image.subfolder, image.filename))
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* fs.writeFile(file, yield* comfy("GetImage", image))
      yield* Console.log(`Saved ${file}`)
      return file
    })
  )
})

// The errors a reader can act on get a plain explanation. Everything else
// (ComfyUI answering in a way this client cannot read, a bug) is left for
// `runMain` to report.
export const program = generateImage({ prompt: "a lighthouse on a cliff at dawn, oil painting", outDir: "out" }).pipe(
  // A failed request to ComfyUI is a `ComfyRequestError` whose `reason` says
  // why. `catchReason` handles one reason and leaves the others alone.
  Effect.catchReason("ComfyRequestError", "ComfyUnreachable", () =>
    Console.error("ComfyUI did not answer. Is it running? Set COMFYUI_URL if it is not at http://127.0.0.1:8188.")
  ),
  Effect.catchTags({
    NoCheckpoint: (error) => Console.error(error.message),
    PromptValidationError: (error) =>
      // ComfyUI checked the workflow before queueing it. `nodeErrors` says
      // which node and input it rejected, such as a model it does not have,
      // and `formatValidationError` puts that in a line per input.
      Console.error(`ComfyUI rejected the workflow: ${ComfyError.formatValidationError(error)}`),
    RunFailed: (error) =>
      Console.error(`Node ${error.nodeId ?? "?"} (${error.classType ?? "?"}) failed: ${error.message}`)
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
  program.pipe(Effect.provide([ComfyLive, NodeServices.layer]), NodeRuntime.runMain)
}
