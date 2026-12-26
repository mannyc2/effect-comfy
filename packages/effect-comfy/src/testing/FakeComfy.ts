/**
 * A fake ComfyUI for tests, on a real HTTP server (`layer`) or in memory
 * (`layerClient`).
 *
 * It answers the REST endpoints the handlers use and runs queued prompts one
 * at a time, sending the WebSocket messages ComfyUI sends, in ComfyUI's order
 * and shapes (checked against ComfyUI 892d255: `server.py`, `execution.py`,
 * `main.py`, `comfy_execution/progress.py`, and against what ComfyUI 0.46.0
 * answered when recorded, in `test/recorded/FakeConformance.test.ts`). A
 * prompt's events go only to the socket whose client id queued it, with the
 * prompt's workflow metadata in their data; `status` goes to every socket. Of
 * a prompt queued without a client id, every socket gets what ComfyUI sends
 * every socket of one, its progress, previews and interrupt, and none gets the
 * rest. A socket that connects while a prompt with its client id runs a node
 * is told that node, as ComfyUI tells a client that reconnects (`executing`,
 * with no prompt id). A client whose first message is its `feature_flags`
 * gets the server's.
 *
 * The queue is ComfyUI's `PromptQueue`: a Python heap, which runs the lowest
 * number first, then the lowest id, and which `GET /queue` lists as it holds
 * it. A prompt's number is the `number` its body sends, as Python's `float()`
 * reads it, or else ComfyUI's count, negated when the body's `front` is true
 * (as Python takes truth), so that the prompt runs before the others.
 *
 * One way it differs from ComfyUI: two pending prompts with the same number
 * and the same id make ComfyUI fail, as its heap goes on to compare their
 * workflows, which Python cannot order: `POST /prompt` answers 500, or the
 * worker's thread stops and nothing runs again. The fake runs both instead.
 * The client cannot send such a pair: it never sends a `number`, and ComfyUI
 * gives each prompt a number of its own.
 *
 * A socket that connects with the client id of an open one takes over its
 * messages, as in ComfyUI, which sends the earlier socket nothing more but
 * leaves it open. Another way the fake differs: when that earlier socket
 * closes, ComfyUI forgets the client id, so that the later socket gets
 * nothing more either; the fake forgets only the socket that closed.
 *
 * What a prompt does is what `Options.onPrompt` decides (an `Outcome`), as
 * `layerWith` and `layerClientWith` take it. Left to the fake, as `layer` and
 * `layerClient` leave it, it depends on the class types in its workflow:
 *
 * - `Fails`: a node raises (`execution_error`).
 * - `Interrupted`: the prompt is interrupted (`execution_interrupted`).
 * - `Waits`: the prompt, and those due to run after it, stay queued until the
 *   test calls `release`, or until the prompt is deleted from the queue. One
 *   due to run before it, such as a `front` one, still runs.
 * - `Busy`: the prompt starts, then runs until the test calls `release`
 *   (and succeeds) or ComfyUI is asked to interrupt it, at any time after it
 *   started.
 * - `BadNode`: `POST /prompt` rejects the workflow with a 400. Of the rest
 *   of the workflow the fake checks only the files its loaders name
 *   (below); of the rest of the body, it checks what ComfyUI does before it
 *   validates the workflow: that `float()` takes its `number`, when it sends
 *   one, that there is a workflow, and that a `prompt_id`, when sent, is a
 *   UUID in lowercase.
 * - `DropsRequest`: the `ComfyConnection` the fake provides loses the
 *   `POST /prompt` request, as a dropped connection does, the first time it
 *   sends each prompt: once per `prompt_id`, or per body when the request
 *   names none. Sent again, the request goes through.
 * - `DropsReply`: that connection queues the prompt, then loses the reply,
 *   every time.
 * - anything else: the prompt succeeds.
 *
 * Only a node's `class_type` counts: the same words in an input, a title or a
 * file name change nothing.
 *
 * A workflow that succeeded is cached: sent again, it runs no node, until
 * `POST /free` asks for `free_memory`. The times of a prompt are made up, so
 * that a test can compare them: it runs from start to end at one moment in
 * November 2025, and so takes 0 ms by its history and its job.
 *
 * `POST /prompt` first replaces the nodes of each class the fake lacks and has
 * a replacement for (`nodeReplacements`), as ComfyUI does. Then, unless it
 * rejects the prompt otherwise (`BadNode`, or a `Reject` from
 * `Options.onPrompt`), it checks the file each `LoadImage`, `LoadImageMask`,
 * `LoadImageOutput`, `LoadAudio`, `LoadVideo`, `LoadLatent`, `Load3D` and
 * `Load3DAdvanced` names, as ComfyUI 0.46.4's
 * `VALIDATE_INPUTS` and `validate_prompt` do, in the nodes the output nodes
 * run (those `partial_execution_targets` names, when sent): a file that is
 * not in its annotation's folder (`[output]`), or else the input folder, is a
 * `custom_validation_failed` error of that node, `image - Invalid image file:
 * <name>`. When no output node is left valid, the answer is ComfyUI's 400
 * (`prompt_outputs_failed_validation`, with every failed node in
 * `node_errors`); otherwise the prompt is queued, with those reports in the
 * answer's `node_errors`. So a workflow loads a file only once it is uploaded
 * (`clearUploads` takes it away again), or one the fake starts with.
 *
 * `POST /interrupt` interrupts the running prompt (only the one it names,
 * when its `prompt_id` is one Python takes as true, as ComfyUI does), and
 * `POST /queue` deletes pending prompts (one for each id it is sent) or
 * clears them all, so they never run.
 * Every query parameter is read as aiohttp's `query.get` reads it: the first
 * of a repeated one.
 *
 * Unless `Options` give others, its node classes are those of
 * `Samples.objectInfo`, and its model folders are `checkpoints`, which holds
 * the checkpoints `CheckpointLoaderSimple` offers, and `loras` and `vae`,
 * which are empty. `GET /view_metadata/{folder}` serves `modelMetadata` for
 * those files.
 *
 * It also keeps the user's saved workflows (starting with `savedWorkflows`),
 * which the user data routes read and write as ComfyUI's do, keeps uploaded
 * images, which `GET /view` serves and, once in the input folder itself,
 * `LoadImage` offers (as it offers `cat.png` and `dog.png`, there from the
 * start unless `files` names others), and serves a template gallery
 * (`gallery`). Its folders sit where a
 * ComfyUI started in `/ComfyUI` keeps them (`output`, `input`, `temp`, and
 * `user/default` for the user's data), and it resolves the paths it is sent
 * as ComfyUI does, with Python's
 * `os.path`: a path that climbs out of its folder is refused, unless it
 * climbs back in. As ComfyUI does, it makes the folder of each user data path
 * it is sent, even one it only reads, so a folder stays when its last file
 * goes.
 *
 * `GET /view?channel=rgb` and `channel=a` answer a new PNG of the image's
 * colors or of its alpha, and `POST /upload/mask` stores the original image
 * with the mask's alpha, as ComfyUI does with Pillow. The fake reads only
 * 8-bit PNGs without a palette or interlacing, and writes a mask only under a
 * `.png` name: for other images it answers as ComfyUI answers a file Pillow
 * cannot read, with a 500. It makes no `preview=` re-encodings either: where
 * ComfyUI answers a WebP or JPEG of the image, the fake answers what it would
 * without `preview`, the file itself, or the PNG that `channel` asks for.
 *
 * `GET /api/jobs` and `/api/jobs/{id}` list and describe the queued, running
 * and finished prompts as ComfyUI's `comfy_execution/jobs.py` does, from the
 * same history, with the same filters, sorting, paging and 400s. Each prompt
 * keeps the `extra_data` ComfyUI's `POST /prompt` makes of the body's (with
 * the client id, the workflow metadata, the `Comfy-Usage-Source` header and
 * the time it was queued, and without the API keys ComfyUI keeps apart), and
 * `/queue`, `/history` and `/api/jobs/{id}` give that back.
 *
 * With `Options.assets`, it serves ComfyUI 0.48.0's Assets API, off by default
 * as `--enable-assets` is: the records of uploads and of what each run writes,
 * under the BLAKE3 digests of their bytes, with ComfyUI's filters, sorting,
 * cursors, tags and refusals. `Options.assetHashing` is
 * `--enable-asset-hashing`. The fake differs from ComfyUI in that it:
 *
 * - makes no assets of the files that are there from the start, as it has no
 *   scan of the folders and the models;
 * - reads no `metadata` from a file, such as an image's size;
 * - hashes what a run writes at once, where ComfyUI does so in the background;
 * - words a refusal of a body or a query more briefly, under the same code;
 * - has no EXR previews, and not the filters' older names, `include_tags` and
 *   `exclude_tags`.
 *
 * `GET /node_replacements` answers `nodeReplacements`, ComfyUI's replacements
 * for some of its own nodes. The fake keeps a log as ComfyUI's `app/logger.py`
 * does: each write to ComfyUI's output (the `got prompt` line `POST /prompt`
 * starts with, or what a test writes with `Fake.log`), with its time, the last
 * 300 of them, which `GET /internal/logs/raw` answers. `PATCH
 * /internal/logs/subscribe` subscribes a client id to it, as ComfyUI's
 * `TerminalService` does: its socket then gets each write in a `logs` message,
 * with the terminal's size (80 by 24) the first time ComfyUI reads it, and
 * nothing more once the client id unsubscribes, or has no socket open as the
 * log is written, which unsubscribes it.
 *
 * A test reads what clients sent it from the `Fake` service: the workflows it
 * queued (`submittedWorkflows`), the files uploaded (`uploads`) and the client
 * ids subscribed to the log (`logSubscribers`).
 *
 * It runs on any platform. `layer` needs an `HttpServer`, such as Node's
 * `NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })`,
 * connects with the global `fetch` and `WebSocket`, and also serves
 * `ComfyHost` at `/rpc`, with the token `token`, backed by a
 * `ComfyConnection` to the fake itself. `layerClient` needs nothing: its
 * client's requests go straight to the same routes and its sockets are pairs
 * of objects, with no port, `fetch` or `WebSocket`, and no `/rpc`. Both send
 * the same messages in the same order, and both lose requests and sockets
 * the same way (`DropsRequest`, `dropSockets`).
 *
 * @since 0.0.0
 */
import {
  Array,
  Bytes,
  Clock,
  Context,
  type Duration,
  Effect,
  FiberSet,
  HashSet,
  Latch,
  Layer,
  Option,
  Order,
  Predicate,
  Redacted,
  Record,
  Ref,
  Result,
  Scheduler,
  Schema,
  type Scope,
  Stream,
  String,
  SubscriptionRef
} from "effect"
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpEffect,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
  Multipart,
  Url,
  UrlParams
} from "effect/http"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import * as ComfyClient from "../ComfyClient.ts"
import * as ComfyConnection from "../ComfyConnection.ts"
import * as ComfyHost from "../ComfyHost.ts"
import * as ComfySchema from "../ComfySchema.ts"
import { replaceNodes } from "../internal/replaceNodes.ts"
import * as Wire from "../internal/wire.ts"
import * as ApiWorkflow from "../workflow/ApiWorkflow.ts"
import {
  decodeJson,
  empty,
  guessType,
  json,
  multipartParts,
  queryParam,
  requestJson,
  servedType,
  serverError,
  toJson
} from "./internal/answers.ts"
import * as AssetRoutes from "./internal/assetRoutes.ts"
import * as AssetStore from "./internal/assetStore.ts"
import * as FileLoaders from "./internal/fileLoaders.ts"
import { comfyFolders, inputFolder, outputFolder, pathOf, refOf, refPath } from "./internal/folders.ts"
import * as Jobs from "./internal/jobs.ts"
import * as MemorySocket from "./internal/memorySocket.ts"
import * as Optimistic from "./internal/optimistic.ts"
import * as Png from "./internal/png.ts"
import * as Python from "./internal/python.ts"
import { objectInfo, subgraphEditor, txt2imgEditor, upscale } from "./Samples.ts"

/**
 * The host's bearer token.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const token = Redacted.make("s3cret")

/**
 * One preview image, as ComfyUI would send it.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const previewBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

/**
 * The bytes `GET /view` serves for `ComfyUI_00001_.png`: a 2 by 2 RGBA PNG
 * (red, half-transparent green, transparent blue, white), so that
 * `/view?channel=` and `/upload/mask` have an image to work on.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const imageBytes = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00, 0x00, 0x72, 0xb6, 0x0d, 0x24, 0x00, 0x00, 0x00, 0x14, 0x49,
  0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0x08, 0x1b, 0x18, 0xc0, 0x34, 0x10, 0x00, 0x00,
  0x3f, 0xd7, 0x08, 0x79, 0x5f, 0xc7, 0x6d, 0xb1, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
])

/**
 * The image every prompt that succeeds outputs.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const outputImage: ComfySchema.ImageRef = { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }

/**
 * What `GET /system_stats` sends.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const systemStats = {
  system: {
    os: "posix",
    python_version: "3.12.9",
    embedded_python: false,
    comfyui_version: "0.3.40",
    pytorch_version: "2.7.0+cu128",
    argv: ["main.py"],
    ram_total: 67_000_000_000,
    ram_free: 50_000_000_000
  },
  devices: [
    {
      name: "cuda:0 NVIDIA GeForce RTX 4090 : cudaMallocAsync",
      type: "cuda",
      index: 0,
      vram_total: 25_000_000_000,
      vram_free: 20_000_000_000,
      torch_vram_total: 0,
      torch_vram_free: 0
    }
  ]
}

/**
 * What `GET /features` sends, and the `feature_flags` message a client gets
 * when it sends its own: ComfyUI 0.46.0's.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const serverFeatures = {
  show_signin_button: false,
  enable_telemetry: false,
  partner_run_gate_enabled: true,
  partner_node_token: true,
  local_web_sso: true,
  supports_preview_metadata: true,
  supports_model_type_tags: true,
  max_upload_size: 104_857_600,
  extension: { manager: { supports_v4: true } },
  node_replacements: true,
  assets: false,
  deploy_to_cloud: false
}

/**
 * What `GET /node_replacements` sends: four of the replacements ComfyUI
 * 0.46.4 registers for its own nodes (`comfy_extras/nodes_replacements.py`),
 * as its `NodeReplace.as_dict` writes them.
 *
 * @since 0.0.4
 * @category fixtures
 */
export const nodeReplacements = {
  ResizeImagesByLongerEdge: [
    {
      new_node_id: "ImageScaleToMaxDimension",
      old_node_id: "ResizeImagesByLongerEdge",
      old_widget_ids: ["longer_edge"],
      input_mapping: [
        { new_id: "image", old_id: "images" },
        { new_id: "largest_size", old_id: "longer_edge" },
        { new_id: "upscale_method", set_value: "lanczos" }
      ],
      output_mapping: [{ new_idx: 0, old_idx: 0 }]
    }
  ],
  ImageBatch: [
    {
      new_node_id: "BatchImagesNode",
      old_node_id: "ImageBatch",
      old_widget_ids: null,
      input_mapping: [
        { new_id: "images.image0", old_id: "image1" },
        { new_id: "images.image1", old_id: "image2" }
      ],
      output_mapping: null
    }
  ],
  T2IAdapterLoader: [
    {
      new_node_id: "ControlNetLoader",
      old_node_id: "T2IAdapterLoader",
      old_widget_ids: null,
      input_mapping: [{ new_id: "control_net_name", old_id: "t2i_adapter_name" }],
      output_mapping: null
    }
  ],
  Load3DAnimation: [
    {
      new_node_id: "Load3D",
      old_node_id: "Load3DAnimation",
      old_widget_ids: null,
      input_mapping: null,
      output_mapping: null
    }
  ]
}

/**
 * The metadata `GET /view_metadata/{folder}` sends for the fake's own model
 * files, by folder and file: sample `modelspec.*` keys for the checkpoint
 * `sd_xl_base_1.0.safetensors`. The other checkpoint,
 * `v1-5-pruned-emaonly.safetensors`, has none, as a file whose header holds
 * no `__metadata__`.
 *
 * @since 0.0.4
 * @category fixtures
 */
export const modelMetadata: Readonly<Record<string, Readonly<Record<string, ComfySchema.ModelMetadata>>>> = {
  checkpoints: {
    "sd_xl_base_1.0.safetensors": {
      "modelspec.sai_model_spec": "1.0.0",
      "modelspec.architecture": "stable-diffusion-xl-v1-base",
      "modelspec.title": "SDXL 1.0 Base",
      "modelspec.resolution": "1024x1024"
    }
  }
}

/**
 * The settings `txt2img.json` carries under `extra`.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const savedSettings = { description: "A picture from a prompt", params: { prompt: { input: "Positive.text" } } }

/**
 * The files in the user's `workflows` folder, by path: one in the editor
 * format with template settings, one in the API format in a subfolder, the
 * editor's bookmarks, and a file that is not a workflow.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const savedWorkflows: Readonly<Record<string, unknown>> = {
  "txt2img.json": { ...txt2imgEditor, extra: { "effect-comfy": savedSettings } },
  "api/upscale.json": upscale,
  ".index.json": { favorites: [] },
  "notes.txt": "not a workflow"
}

/**
 * When every saved workflow last changed, in seconds, as ComfyUI sends it: a
 * file's time is finer than a millisecond.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const savedAt = 1_764_000_000.250_123

/**
 * ComfyUI's template gallery, and one custom node's templates.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const gallery: {
  readonly index: ReadonlyArray<unknown>
  readonly custom: Readonly<Record<string, ReadonlyArray<string>>>
  /** Each workflow, by its path under `/templates` or `/api/workflow_templates`. */
  readonly workflows: Readonly<Record<string, unknown>>
} = {
  index: [
    {
      title: "Basics",
      templates: [
        {
          name: "default",
          title: "Image Generation",
          description: "Make a picture",
          mediaType: "image",
          tags: ["Text to Image", "Image"],
          models: ["SD1.5"],
          size: 4_265_146_304,
          usage: 120,
          openSource: true
        }
      ]
    }
  ],
  custom: { "comfyui-scaler": ["scale-photo"] },
  workflows: { "default.json": txt2imgEditor, "comfyui-scaler/scale-photo.json": subgraphEditor }
}

/**
 * A file in one of ComfyUI's folders, and its bytes: one a client uploaded
 * (`Fake.uploads`), or one a prompt writes as it runs (`Outcome`).
 *
 * @since 0.0.4
 * @category models
 */
export const StoredFile = Schema.Struct({ file: ComfySchema.ImageRef, bytes: Schema.Uint8Array })

/**
 * @since 0.0.4
 * @category models
 */
export type StoredFile = typeof StoredFile.Type

// One update of a node's progress bar: `value` of `max`, and the live preview
// ComfyUI sends with it, if any, once it has worked on that step for `takes`.
const Step = Schema.Struct({
  value: Schema.Finite,
  max: Schema.Finite,
  takes: Schema.optional(Schema.Duration),
  preview: Schema.optional(Schema.Struct({ format: Schema.Literals(["jpeg", "png"]), image: Schema.Uint8Array }))
})

// What a prompt that runs shows, however it ends.
const runFields = {
  outputs: Schema.optional(ComfySchema.Outputs),
  progress: Schema.optional(Schema.Record(Schema.String, Schema.Array(Step))),
  takes: Schema.optional(Schema.Record(Schema.String, Schema.Duration)),
  cached: Schema.optional(Schema.Array(Schema.String)),
  files: Schema.optional(Schema.Array(StoredFile))
}

/**
 * What the fake does with a prompt, as `Options.onPrompt` decides when
 * `POST /prompt` sends it:
 *
 * - `Succeed`: the prompt runs, and every node finishes.
 * - `Fail`: the prompt runs until node `nodeId`, which raises: ComfyUI's
 *   `execution_error`, with `exceptionType` (such as
 *   `torch.OutOfMemoryError`), `message` and `traceback`, and the class type
 *   the workflow gives the node.
 * - `Interrupt`: the prompt runs until node `nodeId`, where it is interrupted
 *   (`execution_interrupted`).
 * - `Reject`: `POST /prompt` refuses the workflow with a 400 and ComfyUI's
 *   validation report: `{ error: { type, message, details, extra_info },
 *   node_errors }`, from `errorType`, `message`, `details` (`""` when left
 *   out), `extraInfo` (`{}`) and `nodeErrors` (`{}`), which go on the wire as
 *   they are. Nothing is queued.
 * - `Default`: what the class types in the workflow say (the module doc).
 *
 * A prompt that runs runs the nodes ComfyUI would, each once and after those
 * its inputs link to: its output nodes (those the request names, when it
 * names some, but none whose loader lacks its file) and what they read from,
 * or every node when it has no output node. A node the outcome names runs
 * too, whether the workflow has it or not. Those that `cached` names, which
 * ComfyUI keeps from an earlier prompt, do not run, save the one the prompt
 * stops at. The client hears their ids at the start, and then that each output
 * node among them, or one with `outputs`, is finished, with its `outputs` or
 * `null`. While a node runs, its `progress` steps play (each with its preview,
 * if any); when it finishes, the client hears its `outputs`, if any. It all
 * happens at once, unless `takes` says how long a node works before its first
 * step, or a step's own `takes` how long that step does. An interrupt does not
 * cut that short: the node stops when the time is over, before the client hears
 * of the step. The times that ComfyUI's messages and history give are one fixed
 * moment, whatever `takes` says. The history keeps the outputs of the nodes that
 * finished. As the prompt starts, the fake writes `files`; as a
 * node finishes, `imageBytes` for each file its outputs name that the fake
 * holds no file for, so `GET /view` serves every one.
 *
 * @since 0.0.4
 * @category models
 */
export const Outcome = Schema.TaggedUnion({
  Succeed: runFields,
  Fail: {
    ...runFields,
    nodeId: Schema.String,
    exceptionType: Schema.String,
    message: Schema.String,
    traceback: Schema.optional(Schema.Array(Schema.String))
  },
  Interrupt: { ...runFields, nodeId: Schema.String },
  Reject: {
    errorType: Schema.String,
    message: Schema.String,
    details: Schema.optional(Schema.String),
    extraInfo: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    nodeErrors: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
  },
  Default: {}
})

/**
 * @since 0.0.4
 * @category models
 */
export type Outcome = typeof Outcome.Type

// The outcomes that run the prompt, which a queued prompt keeps.
type Played = Exclude<Outcome, { readonly _tag: "Reject" | "Default" }>

/**
 * A prompt as `POST /prompt` sent it, for `Options.onPrompt` to look at.
 *
 * @since 0.0.4
 * @category models
 */
export interface Prompt {
  /** The id the request named, or the one ComfyUI made for it. */
  readonly promptId: ComfySchema.PromptId
  /** The workflow ComfyUI checks: with each class it renamed replaced (`Options.nodeReplacements`). */
  readonly workflow: ApiWorkflow.ApiWorkflow
  /** The client the request named, whose socket hears how the prompt runs. */
  readonly clientId: string | undefined
  /** The `extra_data` ComfyUI keeps with the prompt, as `/queue` and `/history` give it back. */
  readonly extraData: Readonly<Record<string, unknown>>
  /**
   * The output nodes the request asked ComfyUI to run (its
   * `partial_execution_targets`), or `undefined` when it named none, so
   * that every output node runs.
   */
  readonly outputs: ReadonlyArray<string> | undefined
  /**
   * The output nodes, among those to run, that a loader leaves without its
   * file: ComfyUI does not run them, and refuses the prompt when they are all.
   */
  readonly missingFiles: ReadonlyArray<string>
}

/**
 * What `layerWith` and `layerClientWith` answer in place of the fake's own.
 * Each is optional: left out, the fake answers as `layer` does.
 *
 * @since 0.0.4
 * @category models
 */
export interface Options {
  /**
   * What `GET /object_info` answers, and the classes
   * `GET /object_info/{class}` answers one of. It replaces
   * `Samples.objectInfo`, whose `LoadImage` offers the images in the input
   * folder; this one offers what it says, and, in each input that uploads to
   * the input folder, the files of its kind uploaded since.
   */
  readonly objectInfo?: Readonly<Record<string, unknown>> | undefined
  /** The model folders `GET /models` lists, and the files `GET /models/{folder}` lists in each. */
  readonly models?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
  /**
   * The metadata `GET /view_metadata/{folder}` sends, by folder and file, in
   * place of `modelMetadata`. Only a file `models` (or the fake's own
   * folders) lists has any; a listed file without an entry here has none.
   */
  readonly modelMetadata?:
    | Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>>
    | undefined
  /** What `GET /system_stats` answers, in place of `systemStats`. */
  readonly systemStats?: Readonly<Record<string, unknown>> | undefined
  /**
   * What `GET /features` answers, and the `feature_flags` message a client
   * gets for its own, in place of `serverFeatures`.
   */
  readonly features?: Readonly<Record<string, unknown>> | undefined
  /**
   * Whether ComfyUI runs with `--enable-assets`: whether the Assets API
   * answers, and whether uploads and runs make assets of their files. Left
   * out, it is what `features` says of `assets`, and so false without it, as
   * ComfyUI starts by default.
   */
  readonly assets?: boolean | undefined
  /**
   * Whether ComfyUI runs with `--enable-asset-hashing` too, which it needs to
   * make an asset from a hash (`CreateAssetFromHash`), and to hash what a run
   * writes. False when left out, as ComfyUI starts by default.
   */
  readonly assetHashing?: boolean | undefined
  /**
   * The files the fake's folders hold as it starts, in place of `cat.png` and
   * `dog.png` in the input folder: `GET /view` serves them, and the loaders'
   * check finds them. `outputImage` is there either way.
   */
  readonly files?: ReadonlyArray<StoredFile> | undefined
  /**
   * What `GET /node_replacements` answers, as ComfyUI writes it, in place of
   * `nodeReplacements`.
   */
  readonly nodeReplacements?: Readonly<Record<string, unknown>> | undefined
  /**
   * Decides what each prompt does. The fake calls it in `POST /prompt`, as
   * ComfyUI validates a prompt: after the checks the module doc lists for
   * every body, and before it queues the prompt, so a `Reject` is the
   * answer to that request. Any other outcome plays when the prompt runs,
   * in its turn, and `POST /interrupt` stops it as ComfyUI would: as the next
   * node starts, or as the step that is running ends. Left out, or for a body
   * whose `prompt` is not an object, every prompt is `Default`.
   */
  readonly onPrompt?: ((prompt: Prompt) => Effect.Effect<Outcome, never, Fake>) | undefined
}

/** A text frame `{ type, data }`. */
const frame = (type: string, data: unknown) => toJson({ type, data })

const statusFrame = (queueRemaining: number, sid?: string) =>
  frame("status", {
    status: { exec_info: { queue_remaining: queueRemaining } },
    ...(sid === undefined ? {} : { sid })
  })

type Preview = NonNullable<typeof Step.Type.preview>

// The time that a node or a step takes. One that takes none does not wait for a clock.
const works = (takes: Duration.Duration | undefined): Effect.Effect<void> =>
  takes === undefined ? Effect.void : Effect.sleep(takes)

const u32 = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value)
  return bytes
}

// Binary frame type 4: u32 type, u32 metadata length, metadata JSON, image.
const previewFrame = (
  promptId: string,
  node: string,
  workflow: Readonly<Record<string, unknown>>,
  preview: Preview
): Uint8Array => {
  const metadata = new TextEncoder().encode(
    toJson({
      ...workflow,
      node_id: node,
      prompt_id: promptId,
      display_node_id: node,
      parent_node_id: null,
      real_node_id: node,
      image_type: `image/${preview.format}`
    })
  )
  return Bytes.concat([u32(4), u32(metadata.length), metadata, preview.image])
}

// Binary frame type 3: u32 type, then the prompt id (ComfyUI 0.48.0 and
// later) and the node, each after its u32 length, then the text.
const progressTextFrame = (node: string, text: string, promptId: string | undefined): Uint8Array => {
  const encoder = new TextEncoder()
  const prefixed = (part: string) => {
    const bytes = encoder.encode(part)
    return [u32(bytes.length), bytes]
  }
  return Bytes.concat([
    u32(3),
    ...(promptId === undefined ? [] : prefixed(promptId)),
    ...prefixed(node),
    encoder.encode(text)
  ])
}

interface Job {
  /** ComfyUI's, which orders the queue: a float, which a client may choose. */
  readonly number: number
  readonly promptId: string
  readonly clientId: string | undefined
  readonly prompt: unknown
  /**
   * The scenarios the prompt's nodes pick, which say what a `Default` prompt
   * does. A prompt that `onPrompt` gave another outcome picks none.
   */
  readonly scenarios: HashSet.HashSet<Scenario>
  /** What `onPrompt` said the prompt does as it runs, unless that was `Default`. */
  readonly played: Option.Option<Played>
  /** What ComfyUI adds to the data of each of the prompt's messages. */
  readonly workflow: Readonly<Record<string, unknown>>
  /** What ComfyUI keeps with the prompt, made by `promptExtraData`. */
  readonly extraData: Readonly<Record<string, unknown>>
  /** The output nodes ComfyUI runs: none when the fake queued a prompt that has none. */
  readonly outputsToExecute: ReadonlyArray<string>
  /** The output nodes it does not run, since they failed its check. */
  readonly failedOutputs: ReadonlyArray<string>
  readonly createTime: number
}

interface StoredError {
  readonly node_id: string
  readonly node_type: string
  readonly exception_type: string
  readonly exception_message: string
  readonly traceback: ReadonlyArray<string>
  readonly current_inputs: Record<string, unknown>
  readonly current_outputs: Record<string, unknown>
}

interface HistoryRecord {
  readonly job: Job
  readonly outputs: Record<string, unknown>
  readonly status: {
    readonly status_str: string
    readonly completed: boolean
    readonly messages: ReadonlyArray<readonly [string, unknown]>
  }
  readonly meta: Record<string, unknown>
}

// A `POST /free` body.
const Freeing = Schema.Struct({ free_memory: Schema.optional(Schema.Boolean) })

// A `POST /queue` or `POST /history` body: ids to delete, or everything.
const Deletion = Schema.Struct({
  delete: Schema.optional(Schema.Array(Schema.String)),
  clear: Schema.optional(Schema.Boolean)
})

// ComfyUI reads `number`, `front`, `prompt` and `prompt_id` itself, as Python
// values, so the fake does too.
const PromptBody = Schema.Struct({
  number: Schema.optional(Schema.Unknown),
  front: Schema.optional(Schema.Unknown),
  prompt: Schema.optional(Schema.Unknown),
  prompt_id: Schema.optional(Schema.Unknown),
  client_id: Schema.optional(Schema.String),
  workflow_metadata: Schema.optional(Schema.Unknown),
  extra_data: Schema.optional(Schema.Unknown),
  partial_execution_targets: Schema.optional(Schema.Array(Schema.String))
})

const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))
const decodeWorkflow = Schema.decodeUnknownOption(ApiWorkflow.ApiWorkflow)

// The class types that change what a prompt does, listed in the module doc.
const Scenario = Schema.Literals(["Fails", "Interrupted", "Waits", "Busy", "BadNode", "DropsRequest", "DropsReply"])
type Scenario = typeof Scenario.Type

const decodeScenarioNode = Schema.decodeUnknownResult(Schema.Struct({ class_type: Scenario }))

// Whether a prompt picked a scenario. `HashSet.has` alone would take a
// misspelt name, since a set of scenarios is also a set of strings.
const picks = (picked: HashSet.HashSet<Scenario>, scenario: Scenario): boolean => HashSet.has(picked, scenario)

// The scenarios a prompt's nodes pick. Nodes of other class types, and nodes
// without one, pick none; the fake checks nothing else about a prompt.
const scenarios = (prompt: unknown): HashSet.HashSet<Scenario> =>
  HashSet.fromIterable(
    Array.filterMap(
      Option.match(decodeObject(prompt), { onNone: () => [], onSome: (nodes) => Record.values(nodes) }),
      (node) => Result.map(decodeScenarioNode(node), (decoded) => decoded.class_type)
    )
  )

// The library's prompt id is the one ComfyUI's `validate_job_id` takes.
const isJobId = Schema.is(ComfySchema.NewPromptId)

// How `post_prompt` refuses a body before it validates the prompt.
const refused = (type: string, message: string, details: string) =>
  HttpServerResponse.jsonUnsafe({ error: { type, message, details, extra_info: {} }, node_errors: {} }, { status: 400 })

// A request body that queues a prompt, for the fake's faulty client.
const decodePromptRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ prompt: Schema.Unknown, prompt_id: Schema.optional(Schema.NullOr(Schema.String)) })
  )
)

const decodeWorkflowId = Schema.decodeUnknownOption(
  Schema.Struct({
    extra_pnginfo: Schema.Struct({ workflow: Schema.Struct({ id: Schema.NonEmptyString }) })
  })
)

// ComfyUI keeps workflow metadata that `json.dumps` writes in at most 256
// characters, which counts its spaces and its escapes of anything outside ASCII.
const fitsMetadata = (metadata: Readonly<Record<string, unknown>>) => Python.jsonDumps(metadata).length <= 256

// As ComfyUI's `server.py` does: the body's `workflow_metadata`, when it is
// an object that fits, or else the id of the editor workflow the prompt
// carries, when that fits, or none.
const workflowMetadata = (body: typeof PromptBody.Type): Option.Option<Readonly<Record<string, unknown>>> =>
  Option.orElse(
    Option.filter(decodeObject(body.workflow_metadata), (metadata) => fitsMetadata(metadata)),
    () =>
      Option.filter(
        Option.map(decodeWorkflowId(body.extra_data), (extra) => ({ workflow_id: extra.extra_pnginfo.workflow.id })),
        (metadata) => fitsMetadata(metadata)
      )
  )

// The keys ComfyUI takes out of `extra_data` and keeps apart, so that no
// queue, history or job lists them: `execution.SENSITIVE_EXTRA_DATA_KEYS`.
const sensitiveKeys = ["auth_token_comfy_org", "api_key_comfy_org"]

// The `extra_data` ComfyUI's `POST /prompt` keeps with a prompt, which `/queue`,
// `/history` and `/api/jobs/{id}` all give back: the body's, without its own
// `workflow_metadata` or a sensitive key, then the client id, the workflow
// metadata, the `Comfy-Usage-Source` header unless the body had one, and the
// time it was queued. As in a Python dict, a key set again keeps its place.
const promptExtraData = (
  body: typeof PromptBody.Type,
  usageSource: Option.Option<string>,
  createTime: number
): Readonly<Record<string, unknown>> => {
  const sent = Record.filter(
    Option.getOrElse(decodeObject(body.extra_data), () => ({})),
    (_, key) => key !== "workflow_metadata" && !Array.contains(sensitiveKeys, key)
  )
  return {
    ...sent,
    ...(body.client_id === undefined ? {} : { client_id: body.client_id }),
    ...Option.match(workflowMetadata(body), {
      onNone: () => ({}),
      onSome: (metadata) => ({ workflow_metadata: metadata })
    }),
    ...(Record.has(sent, "comfy_usage_source")
      ? {}
      : Option.match(usageSource, { onNone: () => ({}), onSome: (source) => ({ comfy_usage_source: source }) })),
    create_time: createTime
  }
}

/**
 * A JSON body POSTed to the fake, and the path it was sent to.
 *
 * @since 0.0.5
 * @category models
 */
export interface Post {
  readonly path: string
  readonly body: unknown
}

/**
 * What the fake was sent and holds, for tests to read, and what drives it.
 *
 * @since 0.0.0
 * @category services
 */
export class Fake extends Context.Service<
  Fake,
  {
    /** Every JSON body POSTed to the fake so far, with its path, in order. */
    readonly posts: Effect.Effect<ReadonlyArray<Post>>
    /**
     * The JSON bodies POSTed to one path so far (`/prompt`, `/interrupt`), in
     * order. The fake answers under `/api` too, as ComfyUI does, and names a
     * path here without it either way.
     *
     * @since 0.0.5
     */
    readonly posted: (path: string) => Effect.Effect<ReadonlyArray<unknown>>
    /**
     * The first text message of each WebSocket client, in the order they came:
     * now, then after each change.
     */
    readonly hellos: Stream.Stream<ReadonlyArray<string>>
    /** The class of every `GET /object_info/{class}` so far, in order. */
    readonly classRequests: Effect.Effect<ReadonlyArray<string>>
    /** The user's data files, by path in the user's folder (`workflows/a.json`). */
    readonly files: Effect.Effect<Readonly<Record<string, unknown>>>
    /** The `comfy-user` header of each user data request so far, `""` when absent. */
    readonly users: Effect.Effect<ReadonlyArray<string>>
    /**
     * The raw multipart body of each upload so far, as text, in order.
     *
     * @since 0.0.5
     */
    readonly uploadBodies: Effect.Effect<ReadonlyArray<string>>
    /** Lets prompts with a `Waits` node run, and a running `Busy` one succeed. */
    readonly release: Effect.Effect<void>
    /** Closes every WebSocket from the server side. */
    readonly dropSockets: Effect.Effect<void>
    /**
     * The client id of each open WebSocket, in the order they connected: now,
     * then after each change. A client that connects again before its earlier
     * socket closes is in it twice, though ComfyUI sends only to the later one.
     */
    readonly clients: Stream.Stream<ReadonlyArray<string>>
    /**
     * The workflow of each prompt the fake queued, in the order it queued
     * them. A prompt `POST /prompt` refused is not among them; `posts` holds
     * every body.
     */
    readonly submittedWorkflows: Effect.Effect<ReadonlyArray<ApiWorkflow.ApiWorkflow>>
    /**
     * The files `POST /upload/image`, `/upload/mask` and `/api/assets` wrote
     * that are still there, in the order they were first written, each with
     * its bytes now. An asset uploaded with bytes ComfyUI already has writes
     * none.
     */
    readonly uploads: Effect.Effect<ReadonlyArray<StoredFile>>
    /**
     * Removes every file `uploads` lists, as when ComfyUI's input folder is
     * cleaned, so a workflow that names one names a file that is gone. The
     * assets of those files stay, as missing.
     */
    readonly clearUploads: Effect.Effect<void>
    /**
     * Writes `text` to ComfyUI's output, as one write of its own: Python's
     * `logging` writes an `INFO` line as `"\u{1b}[32m[INFO]\u{1b}[0m got prompt\n"`.
     * The fake keeps it in its log and sends it to the client ids subscribed.
     */
    readonly log: (text: string) => Effect.Effect<void>
    /**
     * Sends every client a message, as ComfyUI and custom nodes do with
     * `PromptServer.instance.send_sync(type, data)`: one of a custom node's own
     * type, or one of ComfyUI's that the fake does not send by itself, such as
     * `chat.waiting`.
     *
     * @since 0.0.5
     */
    readonly send: (type: string, data: Readonly<Record<string, unknown>>) => Effect.Effect<void>
    /**
     * Sends every client the text a node shows on itself, as a node does with
     * `PromptServer.instance.send_progress_text(text, node)`. Without
     * `promptId` it goes as ComfyUI before 0.48.0 sends it.
     *
     * @since 0.0.5
     */
    readonly sendProgressText: (node: string, text: string, promptId?: string) => Effect.Effect<void>
    /** The client ids subscribed to ComfyUI's log: now, then after each change. */
    readonly logSubscribers: Stream.Stream<ReadonlyArray<string>>
  }
>()("effect-comfy/testing/FakeComfy/Fake") {}

type History = ReadonlyArray<readonly [promptId: string, entry: HistoryRecord]>

// The queue and the history in one value, so a prompt moves from one to the
// next in one step, as in ComfyUI, and is never in neither.
interface Prompts {
  readonly running: ReadonlyArray<Job>
  /** ComfyUI's heap of pending prompts. */
  readonly pending: Python.Heap<Job>
  /** In the order prompts first finished, as ComfyUI's dict keeps it. */
  readonly history: History
  /** Whether the test called `release`. */
  readonly released: boolean
  /**
   * Whether ComfyUI was asked to interrupt the running prompt since it
   * started: its `interrupt_processing` flag, which it clears as a prompt
   * starts.
   */
  readonly interrupted: boolean
  /**
   * ComfyUI's `last_node_id`: the node the running prompt started last, when
   * the prompt has a client id. It is cleared as the prompt ends, however it
   * ends.
   */
  readonly lastNode: Option.Option<string>
}

// Python's `<` on two queue items, `(number, prompt_id, prompt, ...)`: by
// number, then by id. Of two items with the same number and id, Python goes
// on to compare the prompts, dicts, which have no order, and raises: in
// `post_prompt`, which fails, or in the worker's thread, which stops for
// good. The fake puts neither first.
const runsBefore = (a: Job, b: Job): boolean => (a.number === b.number ? a.promptId < b.promptId : a.number < b.number)

// As a Python dict does, an id already in the history keeps its place.
const addToHistory = (history: History, promptId: string, entry: HistoryRecord): History =>
  Array.some(history, ([id]) => id === promptId)
    ? Array.map(history, (kept) => (kept[0] === promptId ? ([promptId, entry] as const) : kept))
    : Array.append(history, [promptId, entry] as const)

const remainingIn = ({ pending, running }: Prompts) => running.length + pending.items.length

interface Client {
  readonly clientId: string
  readonly writer: Socket.Writer
  /** Opens once the initial `status` and reconnect `executing` frames have been written. */
  readonly greeted: Latch.Latch
  /** Whether ComfyUI sends to it: not once a later socket took its client id. */
  readonly current: boolean
}

interface State {
  /** The worker, and a running `Busy` prompt, watch it. */
  readonly prompts: SubscriptionRef.SubscriptionRef<Prompts>
  /** Every open WebSocket, in the order they connected. */
  readonly sockets: SubscriptionRef.SubscriptionRef<ReadonlyArray<Client>>
  /** ComfyUI's count, which numbers the prompts sent without a `number`. */
  readonly counter: Ref.Ref<number>
  /** The files in ComfyUI's input, output and temp folders, by path (`/ComfyUI/input/a.png`). */
  readonly images: Ref.Ref<Readonly<Record<string, Uint8Array>>>
  /** The folders ComfyUI made in the user's, by path in it, which stay when the files in them go. */
  readonly folders: Ref.Ref<HashSet.HashSet<string>>
  /** Each prompt that succeeded, as JSON, whose outputs ComfyUI would have cached. */
  readonly succeeded: Ref.Ref<HashSet.HashSet<string>>
  /** Whether `POST /free` asked for an empty cache, which the next prompt starts with. */
  readonly freed: Ref.Ref<boolean>
  /** The paths of the files uploads wrote, in the order first written. */
  readonly uploaded: Ref.Ref<ReadonlyArray<string>>
  /** The workflow of each prompt queued, in order. */
  readonly queued: Ref.Ref<ReadonlyArray<ApiWorkflow.ApiWorkflow>>
  /** ComfyUI's log: its last `logCapacity` writes, oldest first. */
  readonly logs: Ref.Ref<ReadonlyArray<LogWrite>>
  /** The client ids subscribed to the log, in the order they subscribed. */
  readonly logSubscribers: SubscriptionRef.SubscriptionRef<ReadonlyArray<string>>
  /** Every JSON body POSTed, in order. */
  readonly posts: Ref.Ref<ReadonlyArray<Post>>
  /** The first text message of each WebSocket client, in order. */
  readonly hellos: SubscriptionRef.SubscriptionRef<ReadonlyArray<string>>
  /** The class of every `GET /object_info/{class}`, in order. */
  readonly classRequests: Ref.Ref<ReadonlyArray<string>>
  /** The user's data files, by path in the user's folder. */
  readonly files: Ref.Ref<Readonly<Record<string, unknown>>>
  /** The `comfy-user` header of each user data request. */
  readonly users: Ref.Ref<ReadonlyArray<string>>
  /** The raw multipart body of each upload, in order. */
  readonly uploadBodies: Ref.Ref<ReadonlyArray<string>>
  /** Whether ComfyUI has read its terminal's size, which a `logs` message sends only when it changes. */
  readonly terminalSized: Ref.Ref<boolean>
  /** ComfyUI's asset database, and what the Assets API's routes need of the rest. */
  readonly assets: AssetRoutes.FakeAssets["Service"]
  readonly options: Options
}

class FakeState extends Context.Service<FakeState, State>()("effect-comfy/testing/FakeComfy/FakeState") {}

type FakeServices = Fake | FakeState | AssetRoutes.FakeAssets

const queueItem = (job: Job) => [job.number, job.promptId, job.prompt, job.extraData, job.outputsToExecute]

// Sends a message to the socket of one client, or to every client's.
const sendTo = Effect.fnUntraced(function* (state: State, clientId: string | undefined, message: string | Uint8Array) {
  const sockets = yield* SubscriptionRef.get(state.sockets)
  yield* Effect.forEach(
    Array.filter(sockets, (socket) => socket.current && (clientId === undefined || socket.clientId === clientId)),
    (socket) => Effect.andThen(socket.greeted.await, Effect.ignore(socket.writer.write(message))),
    { discard: true }
  )
})

// A write to ComfyUI's output, as `app/logger.py` keeps it: its time and text.
interface LogWrite {
  readonly t: string
  readonly m: string
}

const logCapacity = 300

// What Python's `logging` writes for `logging.info("got prompt")`, colored by
// ComfyUI's `ColoredFormatter`.
const gotPrompt = "\u{1b}[32m[INFO]\u{1b}[0m got prompt\n"

// What ComfyUI reads when it has no terminal, as in a container.
const terminalSize = { cols: 80, rows: 24 }

// ComfyUI writes to its output: `LogInterceptor` keeps the write (in place of
// the last, when it starts with a carriage return and the last did not end
// its line), then, as the stream flushes, `TerminalService` sends it to each
// client id subscribed, unsubscribing those with no socket.
const writeLog = Effect.fnUntraced(function* (state: State, text: string) {
  const write: LogWrite = { t: Python.isoformat((yield* Clock.currentTimeMillis) * 1000), m: text }
  yield* Ref.update(state.logs, (logs) =>
    Array.takeRight(
      Array.append(
        String.startsWith(text, "\r") && Option.exists(Array.last(logs), (last) => !String.endsWith(last.m, "\n"))
          ? Array.dropRight(logs, 1)
          : logs,
        write
      ),
      logCapacity
    )
  )
  const subscribers = yield* SubscriptionRef.get(state.logSubscribers)
  if (!Array.isReadonlyArrayNonEmpty(subscribers)) {
    return
  }
  const sized = yield* Ref.getAndSet(state.terminalSized, true)
  const sockets = yield* SubscriptionRef.get(state.sockets)
  const gone = Array.filter(
    subscribers,
    (id) => !Array.some(sockets, (socket) => socket.current && socket.clientId === id)
  )
  if (Array.isReadonlyArrayNonEmpty(gone)) {
    yield* SubscriptionRef.update(state.logSubscribers, (ids) => Array.filter(ids, (id) => !Array.contains(gone, id)))
  }
  const message = frame("logs", { entries: [write], size: sized ? null : terminalSize })
  yield* Effect.forEach(
    Array.filter(subscribers, (id) => !Array.contains(gone, id)),
    (id) => sendTo(state, id, message),
    { discard: true }
  )
})

// Sends a newly upgraded socket its initial `status` and, when a prompt of
// its client is running a node, the reconnect `executing` frame.
const greet = Effect.fnUntraced(function* (state: State, writer: Socket.Writer, clientId: string) {
  const prompts = yield* SubscriptionRef.get(state.prompts)
  yield* writer.write(statusFrame(remainingIn(prompts), clientId))
  // A client that reconnects while its prompt runs is told the node the
  // prompt started last, with no prompt id.
  if (Option.isSome(prompts.lastNode) && Array.some(prompts.running, (job) => job.clientId === clientId)) {
    yield* writer.write(frame("executing", { node: prompts.lastNode.value }))
  }
})

const succeededStatus = { status_str: "success", completed: true }
const failedStatus = { status_str: "error", completed: false }

// The user's data folder: `default`'s, as ComfyUI without `--multi-user` uses.
const userFolder = ["ComfyUI", "user", "default"]

const decodeClassType = Schema.decodeUnknownOption(Schema.Struct({ class_type: Schema.String }))
const decodeInputs = Schema.decodeUnknownOption(Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Unknown) }))
// An input linked to another node's output, as the API format writes it:
// `[node id, output index]`.
const decodeLink = Schema.decodeUnknownOption(Schema.Tuple([Schema.String, Schema.Finite]))

const classTypeOf = (workflow: ApiWorkflow.ApiWorkflow, node: string): string =>
  Option.getOrElse(
    Option.flatMap(Record.get(workflow, node), (fields) =>
      Option.map(decodeClassType(fields), (decoded) => decoded.class_type)
    ),
    () => ""
  )

const inputsOf = (workflow: ApiWorkflow.ApiWorkflow, node: string): Readonly<Record<string, unknown>> =>
  Option.getOrElse(
    Option.flatMap(Record.get(workflow, node), (fields) =>
      Option.map(decodeInputs(fields), (decoded) => decoded.inputs)
    ),
    () => ({})
  )

// The order the fake runs the nodes of a prompt that `onPrompt` plays: each
// after the nodes its inputs link to, and otherwise in the workflow's order;
// or only the nodes `from`, and those they link to.
// A cycle, which ComfyUI refuses, runs in some order all the same.
const runOrder = (
  workflow: ApiWorkflow.ApiWorkflow,
  from: ReadonlyArray<string> = Record.keys(workflow)
): ReadonlyArray<string> => {
  const visit = (done: ReadonlyArray<string>, node: string, path: HashSet.HashSet<string>): ReadonlyArray<string> =>
    Array.contains(done, node) || HashSet.has(path, node) || !Record.has(workflow, node)
      ? done
      : Array.append(
          Array.reduce(
            Array.getSomes(
              Array.map(Record.values(inputsOf(workflow, node)), (value) =>
                Option.map(decodeLink(value), ([upstream]) => upstream)
              )
            ),
            done,
            (before, upstream) => visit(before, upstream, HashSet.add(path, node))
          ),
          node
        )
  const none: ReadonlyArray<string> = []
  return Array.reduce(from, none, (done, node) => visit(done, node, HashSet.empty()))
}

// What ComfyUI's `execution_error` reports as a node's `current_inputs`: each
// input as a list of its values. The fake has the values of the inputs the
// workflow sets; the others come from nodes it does not run for real.
const currentInputs = (workflow: ApiWorkflow.ApiWorkflow, node: string): Readonly<Record<string, unknown>> =>
  Record.filterMap(inputsOf(workflow, node), (value) =>
    Option.isSome(decodeLink(value)) ? Result.failVoid : Result.succeed([value])
  )

// A node's entry in ComfyUI's `progress_state` message.
const progressEntry = (
  promptId: string,
  node: string,
  value: number,
  max: number,
  nodeState: "running" | "finished"
) => ({
  value,
  max,
  state: nodeState,
  node_id: node,
  prompt_id: promptId,
  display_node_id: node,
  parent_node_id: null,
  real_node_id: node
})

// What a played prompt writes as it starts: its files.
const writeFiles = (state: State, files: ReadonlyArray<StoredFile>) =>
  Ref.update(state.images, (images) =>
    Array.reduce(files, images, (all, stored) =>
      Option.match(refPath(stored.file), { onNone: () => all, onSome: (path) => Record.set(all, path, stored.bytes) })
    )
  )

// What a node of a played prompt writes as it runs: `imageBytes` for each file
// its output names that the fake has none for.
const writeOutput = (state: State, node: string, output: ComfySchema.NodeOutput) =>
  Ref.update(state.images, (images) =>
    Array.reduce(ComfySchema.filesOf({ [node]: output }), images, (all, ref) =>
      Option.match(
        Option.filter(refPath(ref), (path) => !Record.has(all, path)),
        { onNone: () => all, onSome: (path) => Record.set(all, path, imageBytes) }
      )
    )
  )

const assetsEnabled = (options: Options): boolean =>
  options.assets ?? Option.contains(Record.get(options.features ?? serverFeatures, "assets"), true)

const fakeLayer = (options: Options) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const images = yield* Ref.make<Readonly<Record<string, Uint8Array>>>({
        [pathOf([...outputFolder, outputImage.filename])]: imageBytes,
        ...(options.files === undefined
          ? {
              // The images the samples' `LoadImage` offers.
              [pathOf([...inputFolder, "cat.png"])]: imageBytes,
              [pathOf([...inputFolder, "dog.png"])]: imageBytes
            }
          : Record.fromEntries(
              Array.getSomes(
                Array.map(options.files, (stored) =>
                  Option.map(refPath(stored.file), (path) => [path, stored.bytes] as const)
                )
              )
            ))
      })
      const uploaded = yield* Ref.make<ReadonlyArray<string>>([])
      const posts = yield* Ref.make<ReadonlyArray<Post>>([])
      const uploadBodies = yield* Ref.make<ReadonlyArray<string>>([])
      const state: State = {
        prompts: yield* SubscriptionRef.make<Prompts>({
          running: [],
          pending: { items: [], lessThan: runsBefore },
          history: [],
          released: false,
          interrupted: false,
          lastNode: Option.none()
        }),
        sockets: yield* SubscriptionRef.make<ReadonlyArray<Client>>([]),
        counter: yield* Ref.make(0),
        images,
        folders: yield* Ref.make(HashSet.empty<string>()),
        succeeded: yield* Ref.make(HashSet.empty<string>()),
        freed: yield* Ref.make(false),
        uploaded,
        queued: yield* Ref.make<ReadonlyArray<ApiWorkflow.ApiWorkflow>>([]),
        logs: yield* Ref.make<ReadonlyArray<LogWrite>>([]),
        logSubscribers: yield* SubscriptionRef.make<ReadonlyArray<string>>([]),
        posts,
        hellos: yield* SubscriptionRef.make<ReadonlyArray<string>>([]),
        classRequests: yield* Ref.make<ReadonlyArray<string>>([]),
        files: yield* Ref.make(Record.mapKeys(savedWorkflows, (path) => `workflows/${path}`)),
        users: yield* Ref.make<ReadonlyArray<string>>([]),
        uploadBodies,
        terminalSized: yield* Ref.make(false),
        assets: {
          enabled: assetsEnabled(options),
          hashing: options.assetHashing === true,
          modelFolders: Record.keys(options.models ?? modelFolders),
          store: yield* Ref.make(AssetStore.empty),
          files: images,
          uploaded,
          posts,
          uploadBodies
        },
        options
      }

      const broadcastStatus = Effect.flatMap(SubscriptionRef.get(state.prompts), (prompts) =>
        sendTo(state, undefined, statusFrame(remainingIn(prompts)))
      )

      // Whether the running prompt ends interrupted (true) or released (false):
      // it waits for either, and an interrupt asked for since it started counts
      // however early it came. When both have come, the interrupt wins, as a
      // node that checks for one before it finishes would see it.
      const busy = SubscriptionRef.changes(state.prompts).pipe(
        Stream.filter((prompts) => prompts.interrupted || prompts.released),
        Stream.runHead,
        Effect.map((found) => Option.exists(found, (prompts) => prompts.interrupted))
      )

      // `PromptQueue.get`: the worker takes the least pending prompt, first in
      // the heap, and runs it, unless it is a `Waits` prompt the test has not
      // released. As the prompt starts, ComfyUI forgets any interrupt asked for
      // before (`execute_async`).
      const take = SubscriptionRef.modifySome(
        state.prompts,
        (prompts): readonly [Option.Option<Job>, Option.Option<Prompts>] => {
          const held = Option.exists(
            Array.head(prompts.pending.items),
            (job) => !prompts.released && picks(job.scenarios, "Waits")
          )
          return Option.match(held ? Option.none() : Python.pop(prompts.pending), {
            onNone: () => [Option.none(), Option.none()],
            onSome: ([job, pending]) => [
              Option.some(job),
              Option.some({ ...prompts, pending, running: [job], interrupted: false, lastNode: Option.none() })
            ]
          })
        }
      )

      // ComfyUI's prompt worker (main.py `prompt_worker`), one prompt at a time.
      const runJob = Effect.fnUntraced(function* (job: Job) {
        const { promptId } = job
        const timestamp = 1_764_000_000_000
        // As ComfyUI's `send_sync` does while the prompt runs, every message
        // carries the prompt's workflow metadata; the history keeps the data
        // without it. Its progress, previews and interrupt go to the prompt's
        // client, or to every client when it has none (`sid=None`). The rest
        // ComfyUI sends only to a client the prompt names.
        const sendOrBroadcast = (type: string, data: Record<string, unknown>) =>
          sendTo(state, job.clientId, frame(type, { ...job.workflow, ...data }))
        const send = (type: string, data: Record<string, unknown>) =>
          job.clientId === undefined ? Effect.void : sendOrBroadcast(type, data)
        const messages = yield* Ref.make<ReadonlyArray<readonly [string, unknown]>>([])
        // ComfyUI's `add_message`: kept for the history, and sent.
        const record = (type: string, data: Record<string, unknown>, deliver = send) =>
          Effect.andThen(
            Ref.update(messages, (all) => [...all, [type, data] as const]),
            deliver(type, data)
          )
        // ComfyUI's progress registry: each node that started, as it stands.
        const started = yield* Ref.make<Readonly<Record<string, unknown>>>({})
        const showProgress = (node: string, value: number, max: number, phase: "running" | "finished") =>
          Effect.flatMap(
            Ref.updateAndGet(started, (all) => Record.set(all, node, progressEntry(promptId, node, value, max, phase))),
            (all) => sendOrBroadcast("progress_state", { prompt_id: promptId, nodes: all })
          )
        // A node starts: ComfyUI tells the prompt's client, and keeps the node to
        // tell that client again should it reconnect.
        const executing = (node: string) =>
          job.clientId === undefined
            ? Effect.void
            : Effect.andThen(
                SubscriptionRef.update(state.prompts, (prompts) => ({ ...prompts, lastNode: Option.some(node) })),
                send("executing", { node, display_node: node, prompt_id: promptId })
              )
        const save = AssetRoutes.registerOutput(state.assets, { images: [outputImage] }, promptId)

        // `execute_async` forgets the node as it ends, then `task_done` writes
        // the history and updates the queue, then the worker tells the client
        // the prompt is over.
        const finish = Effect.fnUntraced(function* (
          outputs: Record<string, unknown>,
          status: { readonly status_str: string; readonly completed: boolean },
          meta: Record<string, unknown> = {}
        ) {
          const sent = yield* Ref.get(messages)
          yield* SubscriptionRef.update(state.prompts, (prompts) => ({
            ...prompts,
            running: [],
            lastNode: Option.none(),
            history: addToHistory(prompts.history, promptId, {
              job,
              outputs,
              status: { ...status, messages: sent },
              meta
            })
          }))
          yield* broadcastStatus
          yield* send("executing", { node: null, prompt_id: promptId })
        })

        // A prompt `onPrompt` gave an outcome: its nodes run one at a time, as
        // ComfyUI's `execute_async` runs them, until one fails or the prompt is
        // interrupted. ComfyUI checks for an interrupt as a node starts, and as
        // each step of its progress ends, before it tells anyone of the step.
        const play = Effect.fnUntraced(function* (outcome: Played) {
          const workflow = Option.getOrElse(decodeObject(job.prompt), () => ({}))
          const outputs = outcome.outputs ?? {}
          const progress = outcome.progress ?? {}
          const stopsAt = Outcome.guards.Succeed(outcome) ? Option.none<string>() : Option.some(outcome.nodeId)
          const named = [...Record.keys(progress), ...Record.keys(outputs), ...Option.toArray(stopsAt)]
          // The nodes ComfyUI runs, and those the outcome names; a prompt with
          // no output node, which ComfyUI refuses, runs them all.
          const needed = HashSet.fromIterable([
            ...(Array.isReadonlyArrayNonEmpty(job.outputsToExecute)
              ? runOrder(workflow, job.outputsToExecute)
              : Record.keys(workflow)),
            ...named
          ])
          const [cached, nodes] = Array.partition(
            Array.filter(
              Array.dedupe([...Array.filter(runOrder(workflow), (node) => HashSet.has(needed, node)), ...named]),
              (node) => !Array.contains(job.failedOutputs, node)
            ),
            (node) =>
              Array.contains(outcome.cached ?? [], node) && !Option.contains(stopsAt, node)
                ? Result.succeed(node)
                : Result.fail(node)
          )
          const ran = yield* Ref.make<ReadonlyArray<string>>([])
          const shown = yield* Ref.make<Readonly<Record<string, ComfySchema.NodeOutput>>>({})
          const interrupted = Effect.map(SubscriptionRef.get(state.prompts), (prompts) => prompts.interrupted)
          // The history keeps the outputs of the nodes that finished, and where each came from.
          const end = (status: { readonly status_str: string; readonly completed: boolean }) =>
            Effect.flatMap(Ref.get(shown), (sent) => {
              const kept = Record.getSomes(Record.map(outputs, (_, node) => Record.get(sent, node)))
              return finish(
                kept,
                status,
                Record.map(kept, (_, node) => ({
                  node_id: node,
                  display_node: node,
                  parent_node: null,
                  real_node_id: node
                }))
              )
            })
          const interrupt = (node: string) =>
            Effect.gen(function* () {
              yield* record(
                "execution_interrupted",
                {
                  prompt_id: promptId,
                  node_id: node,
                  node_type: classTypeOf(workflow, node),
                  executed: yield* Ref.get(ran),
                  timestamp
                },
                (type, data) => sendOrBroadcast(type, data)
              )
              yield* end(failedStatus)
            })

          // Tells the client what a node put out, if anything, and keeps it for the history.
          const showOutput = Effect.fnUntraced(function* (node: string) {
            const written = Record.get(outputs, node)
            if (Option.isSome(written)) {
              yield* writeOutput(state, node, written.value)
              const output = yield* AssetRoutes.registerOutput(state.assets, written.value, promptId)
              yield* Ref.update(shown, (all) => Record.set(all, node, output))
              yield* send("executed", { node, display_node: node, output, prompt_id: promptId })
            }
          })

          yield* writeFiles(state, outcome.files ?? [])
          yield* record("execution_start", { prompt_id: promptId, timestamp })
          yield* record("execution_cached", { nodes: cached, prompt_id: promptId, timestamp })
          // ComfyUI finishes the output nodes it has cached first, and looks at no other cached node.
          const isTold = (node: string) => Record.has(outputs, node) || Array.contains(job.outputsToExecute, node)
          for (const node of Array.filter(cached, (each) => isTold(each))) {
            yield* Record.has(outputs, node)
              ? showOutput(node)
              : send("executed", { node, display_node: node, output: null, prompt_id: promptId })
            yield* showProgress(node, 1, 1, "finished")
          }
          for (const node of nodes) {
            yield* showProgress(node, 0, 1, "running")
            yield* executing(node)
            if (yield* interrupted) {
              yield* interrupt(node)
              return
            }
            yield* works(Option.getOrUndefined(Record.get(outcome.takes ?? {}, node)))
            const steps = Option.getOrElse(Record.get(progress, node), () => [])
            for (const step of steps) {
              yield* works(step.takes)
              if (yield* interrupted) {
                yield* interrupt(node)
                return
              }
              yield* showProgress(node, step.value, step.max, "running")
              if (step.preview !== undefined) {
                yield* sendTo(state, job.clientId, previewFrame(promptId, node, job.workflow, step.preview))
              }
              yield* sendOrBroadcast("progress", { value: step.value, max: step.max, prompt_id: promptId, node })
            }
            if (Outcome.guards.Interrupt(outcome) && outcome.nodeId === node) {
              yield* interrupt(node)
              return
            }
            if (Outcome.guards.Fail(outcome) && outcome.nodeId === node) {
              yield* record("execution_error", {
                prompt_id: promptId,
                node_id: node,
                node_type: classTypeOf(workflow, node),
                executed: yield* Ref.get(ran),
                // ComfyUI's tips would follow the line break.
                exception_message: `${outcome.message}\n`,
                exception_type: outcome.exceptionType,
                traceback: outcome.traceback ?? [],
                current_inputs: currentInputs(workflow, node),
                current_outputs: Record.keys(workflow),
                timestamp
              })
              yield* end(failedStatus)
              return
            }
            yield* showOutput(node)
            // ComfyUI finishes a node's progress at its `max`.
            const max = Option.match(Array.last(steps), { onNone: () => 1, onSome: (step) => step.max })
            yield* showProgress(node, max, max, "finished")
            yield* Ref.update(ran, (before) => [...before, node])
          }
          yield* record("execution_success", { prompt_id: promptId, timestamp })
          yield* end(succeededStatus)
        })

        if (Option.isSome(job.played)) {
          yield* play(job.played.value)
          return
        }
        yield* record("execution_start", { prompt_id: promptId, timestamp })
        // A prompt that ran before is cached whole: ComfyUI runs nothing and
        // sends the outputs it kept.
        const key = toJson(job.prompt)
        if (yield* Ref.getAndSet(state.freed, false)) {
          yield* Ref.set(state.succeeded, HashSet.empty())
        }
        if (HashSet.has(yield* Ref.get(state.succeeded), key)) {
          const nodes = Option.match(decodeObject(job.prompt), { onNone: () => [], onSome: (all) => Record.keys(all) })
          yield* record("execution_cached", { nodes, prompt_id: promptId, timestamp })
          const output = yield* save
          yield* send("executed", { node: "9", display_node: "9", output, prompt_id: promptId })
          yield* sendOrBroadcast("progress_state", {
            prompt_id: promptId,
            nodes: { "9": progressEntry(promptId, "9", 1, 1, "finished") }
          })
          yield* record("execution_success", { prompt_id: promptId, timestamp })
          yield* finish({ "9": output }, succeededStatus)
          return
        }
        yield* record("execution_cached", { nodes: ["4"], prompt_id: promptId, timestamp })
        yield* showProgress("3", 0, 1, "running")
        yield* executing("3")

        if (picks(job.scenarios, "Fails")) {
          const err: StoredError = {
            node_id: "3",
            node_type: "KSampler",
            exception_message: "CUDA out of memory\n",
            exception_type: "torch.OutOfMemoryError",
            traceback: ["  File ...\n"],
            current_inputs: {},
            current_outputs: {}
          }
          yield* record("execution_error", {
            prompt_id: promptId,
            ...err,
            executed: ["4"],
            timestamp
          })
          yield* finish({}, failedStatus)
          return
        }
        yield* showProgress("3", 1, 2, "running")
        yield* sendOrBroadcast("progress", { value: 1, max: 2, prompt_id: promptId, node: "3" })

        if (picks(job.scenarios, "Interrupted") || (picks(job.scenarios, "Busy") && (yield* busy))) {
          yield* record(
            "execution_interrupted",
            { prompt_id: promptId, node_id: "3", node_type: "KSampler", executed: ["4"], timestamp },
            (type, data) => sendOrBroadcast(type, data)
          )
          yield* finish({}, failedStatus)
          return
        }
        yield* showProgress("3", 2, 2, "running")
        yield* sendTo(
          state,
          job.clientId,
          previewFrame(promptId, "3", job.workflow, { format: "jpeg", image: previewBytes })
        )
        yield* sendOrBroadcast("progress", { value: 2, max: 2, prompt_id: promptId, node: "3" })
        yield* showProgress("3", 2, 2, "finished")
        yield* showProgress("9", 0, 1, "running")
        yield* executing("9")
        const output = yield* save
        yield* send("executed", { node: "9", display_node: "9", output, prompt_id: promptId })
        yield* showProgress("9", 1, 1, "finished")
        yield* record("execution_success", { prompt_id: promptId, timestamp })
        yield* Ref.update(state.succeeded, (keys) => HashSet.add(keys, key))
        yield* finish({ "9": output }, succeededStatus)
      })

      // The worker tries to take a prompt each time the queue changes, so one
      // that is queued, deleted or released starts when the worker is free.
      // Changes while a prompt runs wait their turn, then find the queue as it is.
      yield* Effect.forkScoped(
        Stream.runForEach(SubscriptionRef.changes(state.prompts), () =>
          Effect.flatMap(take, (job) =>
            Option.match(job, {
              onNone: () => Effect.void,
              // `get` tells every client the queue changed, as `put` did.
              onSome: (next) => Effect.andThen(broadcastStatus, runJob(next))
            })
          )
        )
      )

      const fake = Fake.of({
        posts: Ref.get(state.posts),
        posted: (path) =>
          Effect.map(Ref.get(state.posts), (all) =>
            Array.filterMap(all, (post) => (post.path === path ? Result.succeed(post.body) : Result.failVoid))
          ),
        hellos: SubscriptionRef.changes(state.hellos),
        classRequests: Ref.get(state.classRequests),
        files: Ref.get(state.files),
        users: Ref.get(state.users),
        uploadBodies: Ref.get(state.uploadBodies),
        release: SubscriptionRef.update(state.prompts, (prompts) => ({ ...prompts, released: true })),
        dropSockets: Effect.gen(function* () {
          const sockets = yield* SubscriptionRef.getAndSet(state.sockets, [])
          yield* Effect.forEach(sockets, (socket) => Effect.ignore(socket.writer.write(new Socket.CloseEvent(1001))), {
            discard: true
          })
        }),
        clients: Stream.map(SubscriptionRef.changes(state.sockets), (sockets) =>
          Array.map(sockets, (socket) => socket.clientId)
        ),
        submittedWorkflows: Ref.get(state.queued),
        uploads: Effect.gen(function* () {
          const files = yield* Ref.get(state.images)
          const paths = yield* Ref.get(state.uploaded)
          return Array.getSomes(
            Array.map(paths, (path) =>
              Option.flatMap(Record.get(files, path), (bytes) => Option.map(refOf(path), (file) => ({ file, bytes })))
            )
          )
        }),
        clearUploads: Effect.gen(function* () {
          const paths = yield* Ref.getAndSet(state.uploaded, [])
          yield* Ref.update(state.images, (files) => Record.filter(files, (_, path) => !Array.contains(paths, path)))
          yield* Ref.update(state.assets.store, (store) => AssetStore.retire(store, paths))
        }),
        log: (text) => writeLog(state, text),
        send: (type, data) => sendTo(state, undefined, frame(type, data)),
        sendProgressText: (node, text, promptId) => sendTo(state, undefined, progressTextFrame(node, text, promptId)),
        logSubscribers: SubscriptionRef.changes(state.logSubscribers)
      })
      return Context.make(Fake, fake).pipe(
        Context.add(FakeState, state),
        Context.add(AssetRoutes.FakeAssets, state.assets)
      )
    })
  )

// Prompt ids are UUIDs, never integer-like, so an object keeps their order.
const toLegacyHistory = (record: HistoryRecord) => ({
  prompt: queueItem(record.job),
  outputs: record.outputs,
  status: record.status,
  meta: record.meta
})

const historyJson = (entries: History) =>
  json(Record.fromEntries(Array.map(entries, ([id, record]) => [id, toLegacyHistory(record)] as const)))

const ExtraPngInfo = Schema.Struct({
  extra_pnginfo: Schema.Struct({ workflow: Schema.Struct({ id: Schema.optional(Schema.Unknown) }) })
})
const decodeExtraPngInfo = Schema.decodeUnknownOption(ExtraPngInfo)

// `jobs.py`'s `_extract_job_metadata`: the editor workflow's id, if any.
const jobWorkflowId = (job: Job): unknown =>
  Option.getOrUndefined(
    Option.flatMapNullishOr(decodeExtraPngInfo(job.extraData), (extra) => extra.extra_pnginfo.workflow.id)
  )

// `prune_dict`: ComfyUI leaves out every key whose value is `None`.
const pruned = (job: Readonly<Record<string, unknown>>) =>
  Record.filter(job, (value) => value !== undefined && value !== null)

// `normalize_queue_item`: a queued or running prompt.
const queuedJob = (job: Job, status: "pending" | "in_progress") =>
  pruned({
    id: job.promptId,
    status,
    priority: job.number,
    create_time: job.createTime,
    outputs_count: 0,
    previewable_outputs_count: 0,
    workflow_id: jobWorkflowId(job)
  })

// The data of the first history message of one of `types`, which the
// history keeps as `[type, data]`.
const messageData = (record: HistoryRecord, types: ReadonlyArray<string>) =>
  Array.findFirst(record.status.messages, ([type, data]) =>
    Array.contains(types, type) ? decodeObject(data) : Option.none()
  )

const timestampOf = (data: Option.Option<Readonly<Record<string, unknown>>>) =>
  Option.getOrUndefined(Option.flatMap(data, (fields) => Record.get(fields, "timestamp")))

// `normalize_history_item`: a prompt in the history. An error that came with
// an interrupt is a cancel.
const historyJob = (record: HistoryRecord) => {
  const ended = messageData(record, ["execution_success", "execution_error", "execution_interrupted"])
  const error = messageData(record, ["execution_error"])
  const interrupted = Option.isSome(messageData(record, ["execution_interrupted"]))
  const status = record.status.status_str === "error" ? (interrupted ? "cancelled" : "failed") : "completed"
  const summary = Jobs.outputsSummary(record.outputs)
  return pruned({
    id: record.job.promptId,
    status,
    priority: record.job.number,
    create_time: record.job.createTime,
    execution_start_time: timestampOf(messageData(record, ["execution_start"])),
    execution_end_time: timestampOf(ended),
    execution_error: Option.getOrUndefined(error),
    outputs_count: summary.count,
    previewable_outputs_count: summary.previewable,
    preview_output: summary.preview,
    workflow_id: jobWorkflowId(record.job)
  })
}

// `get_job` for a prompt in the history: its outputs (3D files named by a
// string made files, `None` items dropped), status, meta and what was queued.
const historyJobDetail = (record: HistoryRecord) => ({
  ...historyJob(record),
  outputs: Record.map(record.outputs, (nodeOutputs) =>
    Option.match(decodeObject(nodeOutputs), {
      onNone: () => nodeOutputs,
      onSome: (lists) =>
        Record.map(lists, (items, mediaType) =>
          mediaType === "animated" || !Array.isArray(items)
            ? items
            : Array.filterMap(items, (item) =>
                item === null || item === undefined
                  ? Result.failVoid
                  : Result.succeed(
                      Option.getOrElse(Predicate.isString(item) ? Jobs.outputItem(item) : Option.none(), () => item)
                    )
              )
        )
    })
  ),
  execution_status: record.status,
  execution_meta: record.meta,
  workflow: { prompt: record.job.prompt, extra_data: record.job.extraData }
})

// `apply_sorting`: Python's stable sort, by creation time or by how long a
// job ran (0 unless it has both times).
const jobSortKey = (sortBy: string, job: Readonly<Record<string, unknown>>): number => {
  const number = (key: string) =>
    Option.getOrElse(
      Option.filter(Record.get(job, key), (value) => Predicate.isNumber(value)),
      () => 0
    )
  if (sortBy !== "execution_duration") {
    return number("create_time")
  }
  const start = number("execution_start_time")
  const end = number("execution_end_time")
  return start !== 0 && end !== 0 ? end - start : 0
}

// Notes a POSTed JSON body in `posts`, then decodes it.
const recordPost = <A>(path: string, schema: Schema.Decoder<A>) =>
  requestJson.pipe(
    Effect.tap((body) =>
      Effect.flatMap(FakeState, (state) => Ref.update(state.posts, (all) => [...all, { path, body }]))
    ),
    Effect.flatMap((body) => Schema.decodeUnknownEffect(schema)(body)),
    Effect.orDie
  )

const recordUser = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const state = yield* FakeState
  yield* Ref.update(state.users, (all) => [...all, request.headers["comfy-user"] ?? ""])
})

// The folders a user data path is in, from the top, without the user's own:
// `a` and `a/b` for `a/b/c.json`.
const foldersOf = (path: string): ReadonlyArray<string> => {
  const parts = Array.dropRight(String.split(path, "/"), 1)
  return Array.map(parts, (_, i) => Array.join(Array.take(parts, i + 1), "/"))
}

// The user's data as the routes see it: the files, and the folders, both
// those ComfyUI made and those the files are in.
interface UserData {
  readonly files: Readonly<Record<string, unknown>>
  readonly folders: HashSet.HashSet<string>
}

const userData = Effect.gen(function* () {
  const state = yield* FakeState
  const files = yield* Ref.get(state.files)
  const made = yield* Ref.get(state.folders)
  const holding = HashSet.fromIterable(Array.flatMap(Record.keys(files), (file) => foldersOf(file)))
  return { files, folders: HashSet.union(made, holding) }
})

// The user's folder, `""`, is always there.
const isFolder = (data: UserData, path: string) => path === "" || HashSet.has(data.folders, path)

const exists = (data: UserData, path: string) => Record.has(data.files, path) || isFolder(data, path)

// A user data path as ComfyUI's `get_request_user_filepath` reads it: decoded
// once more when it holds a `%`, then resolved in the user's folder. None when
// it leaves the folder, which ComfyUI refuses.
const userFile = (path: string): Option.Option<string> =>
  Option.map(Python.within(userFolder, Python.resolve(userFolder, Python.unquote(path))), (parts) =>
    Array.join(parts, "/")
  )

// `os.makedirs` of the folder a user data path is in, which ComfyUI's
// `get_request_user_filepath` calls when the folder is not there, before the
// route reads or writes the path. False when it fails: a file stands where a
// folder must go.
const makeFolderOf = Effect.fnUntraced(function* (path: string) {
  const data = yield* userData
  const folders = foldersOf(path)
  const blocked = Array.some(folders, (folder) => Record.has(data.files, folder))
  if (Option.exists(Array.last(folders), (parent) => !exists(data, parent)) && blocked) {
    return false
  }
  // Once made, a folder stays when the files in it go.
  const state = yield* FakeState
  yield* Ref.update(state.folders, (made) =>
    HashSet.union(made, HashSet.fromIterable(Array.filter(folders, (folder) => !Record.has(data.files, folder))))
  )
  return true
})

// ComfyUI's `get_user_data_path`: the user data path in a route parameter,
// which the client sends as one encoded segment, or ComfyUI's answer when it
// leaves the user's folder (403), its folder cannot be made (500), or, when
// asked, it is not there (404). The router has decoded the parameter once, as
// aiohttp's `match_info` has, and `userFile` decodes it once more, as
// `get_request_user_filepath` does.
const userDataPath = Effect.fnUntraced(function* (name: "file" | "dest", mustExist: boolean) {
  const params = yield* HttpRouter.params
  const path = userFile(
    Option.getOrElse(
      Option.flatMap(Record.get(params, name), (value) => Option.fromUndefinedOr(value)),
      () => ""
    )
  )
  if (Option.isNone(path)) {
    return Result.fail(empty(403))
  }
  if (!(yield* makeFolderOf(path.value))) {
    return Result.fail(serverError)
  }
  if (mustExist && !exists(yield* userData, path.value)) {
    return Result.fail(empty(404))
  }
  return Result.succeed(path.value)
})

// The files `glob` finds in a user data folder, by path from it: those in
// it, or with `recurse` in every folder below it too. Like `glob`, it passes
// over names that start with `.`. A file has nothing in it.
const globbed = (data: UserData, folder: string, recurse: boolean): ReadonlyArray<string> => {
  const prefix = folder === "" ? "" : `${folder}/`
  return Array.filter(
    Array.filterMap(Record.keys(data.files), (file) =>
      String.startsWith(file, prefix) ? Result.succeed(String.slice(file, prefix.length)) : Result.failVoid
    ),
    (path) => {
      const parts = String.split(path, "/")
      return (recurse || parts.length === 1) && !Array.some(parts, (part) => String.startsWith(part, "."))
    }
  )
}

type Listed =
  | { readonly name: string; readonly path: string; readonly type: "directory" }
  | {
      readonly name: string
      readonly path: string
      readonly type: "file"
      readonly size: number
      readonly modified: number
    }

const isIn = (folder: string, path: string) => Array.join(Array.dropRight(String.split(path, "/"), 1), "/") === folder

// `os.walk` from a user data folder, as `GET /v2/userdata` takes it: at each
// level its folders, then its files, then what each folder holds, with paths
// from the user's folder. Each level is in order of name here, where ComfyUI
// gets the file system's order.
const walk = (data: UserData, folder: string): ReadonlyArray<Listed> => {
  const byName = (paths: Iterable<string>) =>
    Array.sort(
      Array.filter(Array.fromIterable(paths), (path) => isIn(folder, path)),
      Order.mapInput(Python.strOrder, (path: string) => Python.basename(path))
    )
  const folders = byName(data.folders)
  return [
    ...Array.map(folders, (path): Listed => ({ name: Python.basename(path), path, type: "directory" })),
    ...Array.map(byName(Record.keys(data.files)), (path): Listed => ({
      name: Python.basename(path),
      path,
      type: "file",
      size: 100,
      modified: savedAt
    })),
    ...Array.flatMap(folders, (path) => walk(data, path))
  ]
}

// How `GET /v2/userdata` sorts the walk: folders first, then by name in lower
// case. The sort is stable, so names that are the same keep the walk's order.
const listingOrder: Order.Order<Listed> = Order.combine(
  Order.mapInput(Order.Boolean, (entry: Listed) => entry.type !== "directory"),
  Order.mapInput(Python.strOrder, (entry: Listed) => String.toLowerCase(entry.name))
)

// A file's details, as `full_info=true` asks for, its times in whole milliseconds.
const fileInfo = (path: string) => {
  const millis = Math.trunc(savedAt * 1000)
  return { path, size: 100, modified: millis, created: millis }
}

// A flag ComfyUI reads with `.lower() == "true"`.
const flag = (name: string) =>
  Effect.map(queryParam(name), (value) => Option.exists(value, (text) => String.toLowerCase(text) === "true"))

// Whether to answer a write with the file's details, or only its path.
const fullInfo = flag("full_info")

// ComfyUI overwrites unless told `overwrite=false`.
const overwrites = Effect.map(queryParam("overwrite"), (value) => !Option.contains(value, "false"))

// A query parameter ComfyUI reads with `int()`: none when it is absent, and a
// failure for text `int()` raises on.
const intParam = (name: string) =>
  Effect.flatMap(queryParam(name), (value) =>
    Option.match(value, {
      onNone: () => Effect.succeedNone,
      onSome: (text) => Effect.asSome(Effect.fromOption(Python.int(text)))
    })
  )

// The entries `get_history` gives: from `offset`, or, when that is negative
// (-1 when absent), the newest `max_items`; then no more than `max_items`,
// but one at least, since it counts only after adding an entry.
const historyPage = (history: History, maxItems: Option.Option<number>, offset: Option.Option<number>): History => {
  const from = Option.getOrElse(offset, () => -1)
  const start = from < 0 && Option.isSome(maxItems) ? history.length - maxItems.value : from
  const rest = Array.drop(history, start)
  return Option.match(maxItems, { onNone: () => rest, onSome: (max) => Array.take(rest, Math.max(max, 1)) })
}

const conflict = HttpServerResponse.text("File already exists", { status: 409 })

// ComfyUI's `annotated_filepath`: a name that ends in `[output]`, `[input]` or
// `[temp]` is in that folder, whatever `type` says, and loses the annotation
// and the character before it, meant to be a space.
const annotatedFilepath = (name: string): readonly [name: string, folder: Option.Option<ReadonlyArray<string>>] =>
  Option.getOrElse(
    Array.findFirst(Record.toEntries(comfyFolders), ([type, folder]) =>
      String.endsWith(name, `[${type}]`)
        ? Option.some([String.slice(name, 0, -type.length - 3), Option.some(folder)] as const)
        : Option.none()
    ),
    () => [name, Option.none()] as const
  )

// ComfyUI's `folder_paths.exists_annotated_filepath`: whether a value names a
// file or folder the fake holds, in the folder its annotation names or else
// in the input folder. A path that climbs out of that folder names none.
const existsAnnotated = (images: Readonly<Record<string, Uint8Array>>, name: string): boolean => {
  const [filename, annotated] = annotatedFilepath(name)
  const folder = Option.getOrElse(annotated, () => inputFolder)
  const parts = Python.resolve(folder, filename)
  const inside = Python.within(folder, parts)
  if (Option.isNone(inside)) {
    return false
  }
  // The folder itself, which ComfyUI always has.
  if (Array.isReadonlyArrayEmpty(inside.value)) {
    return true
  }
  const path = pathOf(parts)
  return Record.has(images, path) || Array.some(Record.keys(images), (stored) => String.startsWith(stored, `${path}/`))
}

// One issue of a node in ComfyUI's validation report, as it sends it.
interface Issue {
  readonly type: string
  readonly message: string
  readonly details: string
  readonly extra_info: Readonly<Record<string, unknown>>
}

// A node's entry in the report's `node_errors`.
interface NodeReport {
  readonly errors: ReadonlyArray<Issue>
  readonly dependent_outputs: ReadonlyArray<string>
  readonly class_type: string
}

// What the fake's check of a prompt's files found, as ComfyUI's
// `validate_prompt` reports it: whether every output failed, so that
// `POST /prompt` refuses the prompt, the `details` of that refusal, and the
// report on each node that failed.
interface FileCheck {
  /** The output nodes that passed, which ComfyUI runs. */
  readonly good: ReadonlyArray<string>
  /** The output nodes that failed, which it does not. */
  readonly failed: ReadonlyArray<string>
  readonly refused: boolean
  readonly details: string
  readonly nodeErrors: Readonly<Record<string, NodeReport>>
}

const decodeOutputNode = Schema.decodeUnknownOption(Schema.Struct({ output_node: Schema.Literal(true) }))

// The issues of a node's own check: a loader's whose file is not there, as
// `validate_inputs` reports the reason its `VALIDATE_INPUTS` gives.
const ownIssues = (
  images: Readonly<Record<string, Uint8Array>>,
  workflow: ApiWorkflow.ApiWorkflow,
  node: string
): ReadonlyArray<Issue> =>
  Option.match(FileLoaders.fileOf(classTypeOf(workflow, node), inputsOf(workflow, node)), {
    onNone: () => [],
    onSome: ({ file, input, kind }) =>
      existsAnnotated(images, file)
        ? []
        : [
            {
              type: "custom_validation_failed",
              message: "Custom validation failed for node",
              details: `${input} - Invalid ${kind} file: ${file}`,
              extra_info: { input_name: input }
            }
          ]
  })

/**
 * ComfyUI's `validate_prompt`, for the one check the fake makes of a node: a
 * loader's file. It checks each output node (each whose class the node
 * classes call one, among `targets` when the body names them), and every node
 * it links to before it; a node fails when its own check does or a node it
 * links to fails. As in ComfyUI, an output that fails adds itself to the
 * `dependent_outputs` of every node checked so far whose own check failed,
 * and the refusal's `details` give the issues of the outputs themselves. A
 * prompt with no output node is not refused here: the fake queues it, where
 * ComfyUI answers `prompt_no_outputs`.
 */
const checkFiles = (
  classes: Readonly<Record<string, unknown>>,
  images: Readonly<Record<string, Uint8Array>>,
  workflow: ApiWorkflow.ApiWorkflow,
  targets: ReadonlyArray<string> | undefined
): FileCheck => {
  const isOutput = (node: string) =>
    Option.exists(Record.get(classes, classTypeOf(workflow, node)), (definition) =>
      Option.isSome(decodeOutputNode(definition))
    ) &&
    (targets === undefined || Array.contains(targets, node))
  const outputs = Array.filter(Record.keys(workflow), (node) => isOutput(node))
  // Each node checked, in the order its check ended, as ComfyUI's `validated` dict.
  const validated = new Map<string, { readonly valid: boolean; readonly issues: ReadonlyArray<Issue> }>()
  const validate = (node: string, visiting: ReadonlyArray<string>): boolean => {
    const done = validated.get(node)
    if (done !== undefined) {
      return done.valid
    }
    // A cycle, which ComfyUI refuses and the fake does not check for.
    if (Array.contains(visiting, node)) {
      return true
    }
    const upstream = Array.filter(
      Array.getSomes(Array.map(Record.values(inputsOf(workflow, node)), (value) => decodeLink(value))),
      ([id]) => Record.has(workflow, id)
    )
    // Every link is checked, as ComfyUI checks every input, before the node's own check.
    const linked = Array.map(upstream, ([id]) => validate(id, [...visiting, node]))
    const issues = ownIssues(images, workflow, node)
    const valid = Array.every(linked, (passed) => passed) && Array.isReadonlyArrayEmpty(issues)
    validated.set(node, { valid, issues })
    return valid
  }
  const reports = new Map<string, NodeReport>()
  const refusedFor: Array<Issue> = []
  const good: Array<string> = []
  const failed: Array<string> = []
  for (const output of outputs) {
    if (validate(output, [])) {
      good.push(output)
      continue
    }
    failed.push(output)
    refusedFor.push(...(validated.get(output)?.issues ?? []))
    for (const [node, result] of validated) {
      if (!result.valid && Array.isReadonlyArrayNonEmpty(result.issues)) {
        const report = reports.get(node)
        reports.set(node, {
          errors: result.issues,
          dependent_outputs: [...(report?.dependent_outputs ?? []), output],
          class_type: classTypeOf(workflow, node)
        })
      }
    }
  }
  return {
    good,
    failed,
    refused: Array.isReadonlyArrayNonEmpty(outputs) && !Array.isReadonlyArrayNonEmpty(good),
    details: Array.join(
      Array.map(refusedFor, (issue) => `${issue.message}: ${issue.details}`),
      "\n"
    ),
    nodeErrors: Record.fromEntries(reports)
  }
}

const OriginalRef = Schema.fromJsonString(
  Schema.Struct({
    filename: Schema.String,
    type: Schema.optional(Schema.Unknown),
    subfolder: Schema.optional(Schema.String)
  })
)
const decodeOriginalRef = Schema.decodeUnknownOption(OriginalRef)

/**
 * Where the original that ComfyUI's `/upload/mask` reads lives, as `original_ref`
 * names it. A missing or unreadable `original_ref` makes a 500. An original
 * whose name is empty or climbs out of its folder, of a type ComfyUI does not
 * have, or in a subfolder outside it, has no path: the upload writes nothing
 * and still answers 200, since ComfyUI ignores what the function that writes a
 * mask returns.
 */
const originalPath = (
  originalRef: Option.Option<string>
): Result.Result<Option.Option<string>, HttpServerResponse.HttpServerResponse> => {
  const ref = Option.flatMap(originalRef, (text) => decodeOriginalRef(text))
  if (Option.isNone(ref)) {
    return Result.fail(serverError)
  }
  const [filename, annotated] = annotatedFilepath(ref.value.filename)
  if (filename === "" || String.startsWith(filename, "/") || String.includes(filename, "..")) {
    return Result.succeed(Option.none())
  }
  // A `type` sent as null is not left out: Python looks up `None`, and finds no folder.
  const type = ref.value.type === undefined ? "output" : ref.value.type
  const folder = Option.orElse(annotated, () =>
    Predicate.isString(type) ? Record.get(comfyFolders, type) : Option.none()
  )
  if (Option.isNone(folder)) {
    return Result.succeed(Option.none())
  }
  const subfolder = ref.value.subfolder ?? ""
  const parts = Python.resolve(folder.value, subfolder)
  const directory = subfolder === "" ? Option.some(folder.value) : Option.as(Python.within(folder.value, parts), parts)
  // Unlike `/view`, ComfyUI keeps the whole name here, `/`s and all.
  return Result.succeed(Option.map(directory, (inside) => pathOf(Python.resolve(inside, filename))))
}

/**
 * What ComfyUI's `/upload/mask` writes: `original` in RGBA, with the alpha of
 * `mask`, as a PNG. None when Pillow cannot read either image, which makes a 500.
 */
const withMaskAlpha = Effect.fnUntraced(function* (
  original: Uint8Array,
  mask: Uint8Array
): Effect.fn.Return<Option.Option<Uint8Array>> {
  const originalImage = yield* Png.decode(original)
  const maskImage = yield* Png.decode(mask)
  const masked = Option.flatMap(Option.all([originalImage, maskImage]), ([image, alpha]) =>
    Png.withAlphaOf(image, alpha)
  )
  if (Option.isNone(masked)) {
    return Option.none()
  }
  return Option.some(yield* Png.encode(masked.value))
})

// As ComfyUI's `image_upload` names a file it is not told to overwrite: the
// name it was sent, or `name (1).png` and so on past the files already in the
// folder, stopping at a file with the same bytes, which it keeps.
const uploadName = (
  stored: Readonly<Record<string, Uint8Array>>,
  folder: ReadonlyArray<string>,
  filename: string,
  content: Uint8Array
): string => {
  const [root, extension] = Python.splitext(filename)
  const candidates = [filename, ...Array.makeBy(Record.size(stored) + 1, (i) => `${root} (${i + 1})${extension}`)]
  return Option.getOrElse(
    Array.findFirst(candidates, (name) =>
      Option.match(Record.get(stored, pathOf(Python.resolve(folder, name))), {
        onNone: () => true,
        onSome: (existing) => Bytes.Equivalence(existing, content)
      })
    ),
    () => filename
  )
}

// The extensions Python's `mimetypes` takes for an image's from its own
// table (`guess_type` with `strict=False`, in Python 3.12, with no system
// `mime.types`), with `webp`, which ComfyUI's `extension_mimetypes_cache`
// starts with.
const imageExtensions = HashSet.fromIterable(
  String.split(
    "avif bmp gif heic heif ico ief jpe jpeg jpg pbm pct pgm pic pict png pnm ppm ras rgb svg tif tiff webp xbm xpm xwd",
    " "
  )
)

const extensionOf = (name: string): string =>
  String.includes(name, ".") ? String.toLowerCase(Option.getOrElse(Array.last(String.split(name, ".")), () => "")) : ""

// The choices of `LoadImage`, which ComfyUI lists each time it lists the
// node classes: the files in the input folder itself, not in a folder below
// it, that `filter_files_content_types` takes for images, by the text after
// their last `.`, sorted as Python sorts text.
const inputImages = (stored: Readonly<Record<string, Uint8Array>>): ReadonlyArray<string> => {
  const folder = `${pathOf(inputFolder)}/`
  const names = Array.filterMap(Record.keys(stored), (path) => {
    const name = String.slice(path, folder.length)
    return String.startsWith(path, folder) &&
      !String.includes(name, "/") &&
      HashSet.has(imageExtensions, extensionOf(name))
      ? Result.succeed(name)
      : Result.failVoid
  })
  return Array.sort(names, Python.strOrder)
}

// What `/upload/image` and `/upload/mask` answer of the file they settled on.
const uploadAnswer = Effect.fnUntraced(function* (
  state: State,
  folder: ReadonlyArray<string>,
  file: { readonly name: string; readonly subfolder: string; readonly type: string }
) {
  const path = pathOf(Python.resolve(folder, file.name))
  const asset = yield* AssetRoutes.registerUpload(state.assets, { path, subfolder: file.subfolder, type: file.type })
  return json({ ...file, asset: Option.getOrUndefined(asset) })
})

const decodeFeatureFlags = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.Literal("feature_flags") }))
)
const isFeatureFlags = (message: string) => Option.isSome(decodeFeatureFlags(message))

// The uploads an input offers, by the flag that has the editor upload to it:
// what kind of file ComfyUI's own loaders list for each.
const uploadFlags: Readonly<Record<string, (name: string) => boolean>> = {
  image_upload: (name) => HashSet.has(imageExtensions, extensionOf(name)),
  audio_upload: (name) => Option.exists(guessType(name), (type) => /^(audio|video)\//u.test(type)),
  video_upload: (name) => Option.exists(guessType(name), (type) => String.startsWith(type, "video/")),
  file_upload: (name) => /\.(gltf|glb|obj|fbx|stl|spz|splat|ply|ksplat)$/iu.test(name)
}

// An input's definition with the files in `uploads` it would list by now: one
// that uploads to the input folder, whose choices are its type (`[choices,
// options]`) or its `options` (`["COMBO", { options }]`).
const offering = (uploads: ReadonlyArray<string>, raw: unknown): unknown => {
  if (!Array.isArray(raw)) {
    return raw
  }
  const [type, settings] = raw
  const fields = Option.getOrElse(decodeObject(settings), () => ({}))
  const takes = Array.findFirst(Record.toEntries(uploadFlags), ([name, isKind]) =>
    Option.contains(Record.get(fields, name), true) ? Option.some(isKind) : Option.none()
  )
  const folder = Option.getOrElse(Record.get(fields, "image_folder"), () => "input")
  if (Option.isNone(takes) || folder !== "input") {
    return raw
  }
  const isKind = takes.value
  const more = (choices: ReadonlyArray<unknown>) => [
    ...choices,
    ...Array.filter(uploads, (name) => isKind(name) && !Array.contains(choices, name))
  ]
  if (Array.isArray(type)) {
    return [more(type), settings]
  }
  const options = Record.get(fields, "options")
  return Option.isSome(options) && Array.isArray(options.value)
    ? [type, { ...fields, options: more(options.value) }]
    : raw
}

// The given node classes as they list the uploads in the input folder: those
// in it, and the 3D models, which the editor puts in its `3d`.
const withUploads = Effect.fnUntraced(function* (state: State, classes: Readonly<Record<string, unknown>>) {
  const stored = yield* Ref.get(state.images)
  const folder = `${pathOf(inputFolder)}/`
  const uploads = Array.filterMap(yield* Ref.get(state.uploaded), (path) => {
    const name = String.slice(path, folder.length)
    return String.startsWith(path, folder) &&
      Record.has(stored, path) &&
      (!String.includes(name, "/") || String.startsWith(name, "3d/"))
      ? Result.succeed(name)
      : Result.failVoid
  })
  if (!Array.isReadonlyArrayNonEmpty(uploads)) {
    return classes
  }
  return Record.map(classes, (definition) =>
    Option.getOrElse(
      Option.flatMap(decodeObject(definition), (fields) =>
        Option.map(
          Option.flatMap(Record.get(fields, "input"), (input) => decodeObject(input)),
          (input) => ({
            ...fields,
            input: Record.map(input, (group) =>
              Option.match(decodeObject(group), {
                onNone: () => group,
                onSome: (inputs) => Record.map(inputs, (raw) => offering(uploads, raw))
              })
            )
          })
        )
      ),
      () => definition
    )
  )
})

// The node classes as `GET /object_info` sends them: those the options give,
// with the files uploaded, or else the samples', with `LoadImage` offering the
// images in the input folder now, as ComfyUI calls `LoadImage.INPUT_TYPES` on
// each request.
const nodeClasses = Effect.gen(function* () {
  const state = yield* FakeState
  if (state.options.objectInfo !== undefined) {
    return yield* withUploads(state, state.options.objectInfo)
  }
  const choices = inputImages(yield* Ref.get(state.images))
  return Option.match(
    Option.flatMap(Record.get(objectInfo, "LoadImage"), (definition) => decodeObject(definition)),
    {
      onNone: () => objectInfo,
      onSome: (fields) => ({
        ...objectInfo,
        LoadImage: { ...fields, input: { required: { image: [choices, { image_upload: true }] } } }
      })
    }
  )
})

// The model folders ComfyUI knows, with the files in each, which
// `GET /models/{folder}` lists, unless the options give others. The
// checkpoints are those the samples' `CheckpointLoaderSimple` offers, as
// ComfyUI lists the same folder for both.
const modelFolders: Readonly<Record<string, ReadonlyArray<string>>> = {
  checkpoints: ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"],
  loras: [],
  vae: []
}

// Those uploaded through the Assets API are listed after the others.
const models = Effect.gen(function* () {
  const { images, options } = yield* FakeState
  const paths = Record.keys(yield* Ref.get(images))
  return Record.map(options.models ?? modelFolders, (files, folder) => [
    ...files,
    ...Array.getSomes(Array.map(paths, (path) => AssetStore.modelIn(folder, path)))
  ])
})

const metadataByFolder = Effect.map(FakeState, (state) => state.options.modelMetadata ?? modelMetadata)

// ComfyUI's `folder_paths.map_legacy`, which `/view_metadata` applies and
// `/models/{folder}` does not.
const legacyFolders: Readonly<Record<string, string>> = { unet: "diffusion_models", clip: "text_encoders" }

const features = Effect.map(
  FakeState,
  ({ assets, options }) => options.features ?? { ...serverFeatures, assets: assets.enabled }
)

// ComfyUI makes a client id, `uuid.uuid4().hex`, for a socket that sends none.
const clientIdOf = (sent: Option.Option<string>) =>
  Option.match(
    Option.filter(sent, (id) => id !== ""),
    {
      onNone: () => Effect.map(Python.uuid4, (id) => String.replaceAll(id, "-", "")),
      onSome: (id) => Effect.succeed(id)
    }
  )

// ComfyUI's side of one WebSocket, until it closes.
const serveSocket = Effect.fnUntraced(function* (clientId: string, socket: Socket.Socket) {
  const state = yield* FakeState
  const writer = yield* socket.writer
  // A socket that closed before the fake could read it has nothing to serve.
  const reader = yield* Effect.option(socket.reader)
  if (Option.isNone(reader)) {
    return
  }
  const greeted = yield* Latch.make(false)
  // ComfyUI sends nothing more to an earlier socket with the same client
  // id, which it leaves open, then greets the new one. Broadcasts wait for
  // `greeted` so they cannot overtake the initial `status` and reconnect
  // `executing` frames.
  yield* Effect.acquireRelease(
    SubscriptionRef.update(state.sockets, (sockets) => [
      ...Array.map(sockets, (s) => (s.clientId === clientId ? { ...s, current: false } : s)),
      { clientId, writer, greeted, current: true }
    ]),
    // When the socket closes, it is forgotten, and only it: ComfyUI forgets
    // whichever socket has its client id by then.
    () =>
      Effect.andThen(
        SubscriptionRef.update(state.sockets, (sockets) => Array.filter(sockets, (s) => s.writer !== writer)),
        greeted.open
      )
  )
  yield* Effect.ensuring(greet(state, writer, clientId), greeted.open)
  const hello = Option.filter(
    Option.flatMap(yield* Effect.option(reader.value.pull), (chunk) => Array.head(chunk)),
    (message) => Predicate.isString(message)
  )
  if (Option.isSome(hello)) {
    yield* SubscriptionRef.update(state.hellos, (all) => [...all, hello.value])
    // ComfyUI answers a client's first message, its feature flags, with its own.
    if (isFeatureFlags(hello.value)) {
      yield* writer.write(frame("feature_flags", yield* features))
    }
  }
  yield* Effect.ignore(Effect.forever(reader.value.pull))
})

// `GET /view`: a file of ComfyUI's folders.
const view = Effect.gen(function* () {
  const state = yield* FakeState
  const requested = yield* queryParam("filename")
  // ComfyUI answers a request that names no file with a 404.
  if (Option.isNone(requested)) {
    return empty(404)
  }
  if (String.startsWith(requested.value, "blake3:")) {
    return Option.match(yield* AssetRoutes.viewHash(state.assets, requested.value), {
      onNone: () => empty(404),
      onSome: ({ bytes, contentType }) => HttpServerResponse.uint8Array(bytes, { contentType })
    })
  }
  const [filename, annotated] = annotatedFilepath(requested.value)
  // As ComfyUI does: an empty name, or one that could climb out of its
  // folder, or a folder type it does not have, is a bad request.
  if (filename === "" || String.startsWith(filename, "/") || String.includes(filename, "..")) {
    return empty(400)
  }
  const folder = Option.isSome(annotated)
    ? annotated
    : Record.get(
        comfyFolders,
        Option.getOrElse(yield* queryParam("type"), () => "output")
      )
  if (Option.isNone(folder)) {
    return empty(400)
  }
  // A subfolder that leaves the folder is forbidden.
  const subfolder = yield* queryParam("subfolder")
  const directory = Option.match(subfolder, {
    onNone: () => Option.some(folder.value),
    onSome: (path) => {
      const parts = Python.resolve(folder.value, path)
      return Option.as(Python.within(folder.value, parts), parts)
    }
  })
  if (Option.isNone(directory)) {
    return empty(403)
  }
  // ComfyUI serves the name after the last `/`, from that folder.
  const file = pathOf([...directory.value, Python.basename(filename)])
  const stored = Record.get(yield* Ref.get(state.images), file)
  if (Option.isNone(stored)) {
    return empty(404)
  }
  // `rgb` and `a` have Pillow write the image anew, as a PNG, and fail on
  // a file it cannot read; any other channel serves the file as it is.
  const channel = yield* queryParam("channel")
  const remake = Option.flatMap(channel, (name) =>
    name === "rgb"
      ? Option.some((image: Png.Image) => Png.rgbChannels(image))
      : name === "a"
        ? Option.some((image: Png.Image) => Png.alphaChannel(image))
        : Option.none()
  )
  if (Option.isNone(remake)) {
    return HttpServerResponse.uint8Array(stored.value, { contentType: servedType(guessType(filename)) })
  }
  const image = yield* Png.decode(stored.value)
  if (Option.isNone(image)) {
    return serverError
  }
  return HttpServerResponse.uint8Array(yield* Png.encode(remake.value(image.value)), { contentType: "image/png" })
})

// The routes ComfyUI has twice: as they are here, and under `/api`.
const TwiceRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/system_stats",
    Effect.map(FakeState, (state) => json(state.options.systemStats ?? systemStats))
  ),
  HttpRouter.add(
    "GET",
    "/object_info",
    Effect.map(nodeClasses, (classes) => json(classes))
  ),
  HttpRouter.add(
    "GET",
    "/object_info/:nodeClass",
    Effect.gen(function* () {
      const { nodeClass = "" } = yield* HttpRouter.params
      const state = yield* FakeState
      yield* Ref.update(state.classRequests, (all) => [...all, nodeClass])
      // ComfyUI answers a class it does not have with an empty object.
      return json(
        Option.match(Record.get(yield* nodeClasses, nodeClass), {
          onNone: () => ({}),
          onSome: (definition) => ({ [nodeClass]: definition })
        })
      )
    })
  ),
  HttpRouter.add(
    "GET",
    "/prompt",
    Effect.gen(function* () {
      const state = yield* FakeState
      return json({ exec_info: { queue_remaining: remainingIn(yield* SubscriptionRef.get(state.prompts)) } })
    })
  ),
  HttpRouter.add(
    "GET",
    "/features",
    Effect.map(features, (flags) => json(flags))
  ),
  HttpRouter.add(
    "GET",
    "/node_replacements",
    Effect.map(FakeState, (state) => json(state.options.nodeReplacements ?? nodeReplacements))
  ),
  HttpRouter.add("GET", "/users", json({ storage: "server", migrated: true })),
  HttpRouter.add("GET", "/settings", json({ "Comfy.TutorialCompleted": true })),
  HttpRouter.add(
    "GET",
    "/models",
    Effect.map(models, (folders) => json(Record.keys(folders)))
  ),
  HttpRouter.add(
    "GET",
    "/models/:folder",
    Effect.gen(function* () {
      const { folder = "" } = yield* HttpRouter.params
      return Option.match(Record.get(yield* models, folder), {
        onNone: () => empty(404),
        onSome: (files) => json(files)
      })
    })
  ),
  HttpRouter.add(
    "GET",
    "/view_metadata/:folder",
    Effect.gen(function* () {
      const { folder = "" } = yield* HttpRouter.params
      const filename = yield* queryParam("filename")
      // ComfyUI answers an empty 404 for each reason it has no metadata: no
      // file named, a file not named `.safetensors`, a folder or file it does
      // not have, or a header without `__metadata__`.
      if (Option.isNone(filename) || !String.endsWith(filename.value, ".safetensors")) {
        return empty(404)
      }
      const named = Option.getOrElse(Record.get(legacyFolders, folder), () => folder)
      const listed = Option.exists(Record.get(yield* models, named), (files) => Array.contains(files, filename.value))
      const metadata = Option.flatMap(Record.get(yield* metadataByFolder, named), (files) =>
        Record.get(files, filename.value)
      )
      return listed && Option.isSome(metadata) ? json(metadata.value) : empty(404)
    })
  ),
  HttpRouter.add("GET", "/embeddings", json(["easynegative"])),
  HttpRouter.add(
    "GET",
    "/v2/userdata",
    Effect.gen(function* () {
      yield* recordUser
      // ComfyUI decodes the path once more, and `get_request_user_filepath`
      // once more again when it still holds a `%`.
      const requested = Python.unquote(Option.getOrElse(yield* queryParam("path"), () => ""))
      const path = requested === "" ? Option.some("") : userFile(requested)
      if (Option.isNone(path)) {
        return HttpServerResponse.text("Invalid path requested", { status: 400 })
      }
      const data = yield* userData
      if (!exists(data, path.value)) {
        return HttpServerResponse.text("Requested path not found", { status: 404 })
      }
      if (!isFolder(data, path.value)) {
        return HttpServerResponse.text("Requested path is not a directory", { status: 400 })
      }
      return json(Array.sort(walk(data, path.value), listingOrder))
    })
  ),
  HttpRouter.add(
    "GET",
    "/userdata",
    Effect.gen(function* () {
      yield* recordUser
      const dir = Option.getOrElse(yield* queryParam("dir"), () => "")
      if (dir === "") {
        return HttpServerResponse.text("Directory not provided", { status: 400 })
      }
      const path = userFile(dir)
      if (Option.isNone(path)) {
        return HttpServerResponse.text("Invalid directory", { status: 403 })
      }
      if (!(yield* makeFolderOf(path.value))) {
        return serverError
      }
      const data = yield* userData
      if (!exists(data, path.value)) {
        return HttpServerResponse.text("Directory not found", { status: 404 })
      }
      const listed = globbed(data, path.value, yield* flag("recurse"))
      return (yield* flag("full_info"))
        ? json(Array.map(listed, (file) => fileInfo(file)))
        : (yield* flag("split"))
          ? json(Array.map(listed, (file) => [file, ...String.split(file, "/")]))
          : json(listed)
    })
  ),
  HttpRouter.add(
    "GET",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userDataPath("file", true)
      if (Result.isFailure(path)) {
        return path.failure
      }
      const files = yield* Ref.get((yield* FakeState).files)
      return Option.match(Record.get(files, path.success), { onNone: () => empty(404), onSome: (file) => json(file) })
    })
  ),
  HttpRouter.add(
    "POST",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userDataPath("file", false)
      if (Result.isFailure(path)) {
        return path.failure
      }
      const data = yield* userData
      if (!(yield* overwrites) && exists(data, path.success)) {
        return conflict
      }
      // ComfyUI writes a temporary file in the folder, then replaces the path
      // with it: an `OSError` when the folder is a file or the path a folder,
      // which it answers with a bare 400.
      if (
        isFolder(data, path.success) ||
        Option.exists(Array.last(foldersOf(path.success)), (folder) => Record.has(data.files, folder))
      ) {
        return empty(400)
      }
      const body = yield* Effect.orDie(requestJson)
      yield* Ref.update((yield* FakeState).files, (saved) => Record.set(saved, path.success, body))
      return json((yield* fullInfo) ? fileInfo(path.success) : path.success)
    })
  ),
  HttpRouter.add(
    "POST",
    "/userdata/:file/move/:dest",
    Effect.gen(function* () {
      yield* recordUser
      const from = yield* userDataPath("file", true)
      if (Result.isFailure(from)) {
        return from.failure
      }
      const to = yield* userDataPath("dest", false)
      if (Result.isFailure(to)) {
        return to.failure
      }
      const data = yield* userData
      if (!(yield* overwrites) && exists(data, to.success)) {
        return conflict
      }
      // The fake moves files only, where `shutil.move` moves a folder too.
      const moved = Record.get(data.files, from.success)
      if (Option.isNone(moved)) {
        return empty(404)
      }
      // `shutil.move` onto a folder moves into it, under the same name, and
      // fails when that is taken.
      const target = !isFolder(data, to.success)
        ? to.success
        : to.success === ""
          ? Python.basename(from.success)
          : `${to.success}/${Python.basename(from.success)}`
      if (target !== to.success && exists(data, target)) {
        return serverError
      }
      yield* Ref.set((yield* FakeState).files, Record.set(Record.remove(data.files, from.success), target, moved.value))
      return json((yield* fullInfo) ? fileInfo(target) : target)
    })
  ),
  HttpRouter.add(
    "DELETE",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userDataPath("file", true)
      if (Result.isFailure(path)) {
        return path.failure
      }
      // `os.remove` raises on a folder, which ComfyUI does not catch.
      if (isFolder(yield* userData, path.success)) {
        return serverError
      }
      yield* Ref.update((yield* FakeState).files, (saved) => Record.remove(saved, path.success))
      return HttpServerResponse.empty({ status: 204 })
    })
  ),
  HttpRouter.add(
    "POST",
    "/prompt",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      // ComfyUI logs the request before it reads the body.
      yield* writeLog(state, gotPrompt)
      const text = yield* Effect.orDie(request.text)
      const posted = yield* Effect.orDie(decodeJson(text))
      const body = yield* Effect.orDie(Schema.decodeUnknownEffect(PromptBody)(posted))
      yield* Ref.update(state.posts, (all) => [...all, { path: "/prompt", body: posted }])
      // ComfyUI numbers a body before it checks the rest: by the `number` it
      // sends, which must be one to `float()`, or else by its count, which
      // only then moves on, so a body it refuses uses up a number too.
      const number =
        body.number === undefined
          ? Option.some(
              yield* Effect.map(
                Ref.getAndUpdate(state.counter, (n) => n + 1),
                (count) => (Python.truthy(body.front) ? 0 - count : count)
              )
            )
          : Python.float(body.number)
      if (Option.isNone(number)) {
        return serverError
      }
      if (body.prompt === undefined) {
        return refused("no_prompt", "No prompt provided", "No prompt provided")
      }
      // A missing or null id is ComfyUI's to make.
      if (Predicate.isNotNullish(body.prompt_id) && !isJobId(body.prompt_id)) {
        return refused(
          "invalid_prompt_id",
          "prompt_id must be a valid UUID",
          "prompt_id must be a UUID string in canonical lowercase hyphenated form; omit it to let the server generate one"
        )
      }
      // ComfyUI makes an id for a prompt whose body names none before it
      // validates the prompt, which is when the fake asks `onPrompt`.
      const promptId = isJobId(body.prompt_id) ? body.prompt_id : ComfySchema.PromptId.make(yield* Python.uuid4)
      const createdSeq = yield* Ref.get(state.counter)
      const createTime = 1_700_000_000_000 + createdSeq * 1000
      const extraData = promptExtraData(
        body,
        Option.filter(Option.fromNullishOr(request.headers["comfy-usage-source"]), (source) => source !== ""),
        createTime
      )
      const sent = decodeWorkflow(body.prompt)
      const classes = yield* nodeClasses
      // ComfyUI replaces the classes it renamed before it checks the prompt.
      const workflow = Option.map(sent, (each) =>
        replaceNodes(each, Wire.toNodeReplacements(state.options.nodeReplacements ?? nodeReplacements), (classType) =>
          Record.has(classes, classType)
        )
      )
      const stored = yield* Ref.get(state.images)
      const files = Option.map(workflow, (each) => checkFiles(classes, stored, each, body.partial_execution_targets))
      const outcome = yield* Option.match(
        Option.all([workflow, files, Option.fromUndefinedOr(state.options.onPrompt)]),
        {
          onNone: () => Effect.succeed(Outcome.cases.Default.make({})),
          onSome: ([submitted, { failed }, onPrompt]) =>
            onPrompt({
              promptId,
              workflow: submitted,
              clientId: body.client_id,
              extraData,
              outputs: body.partial_execution_targets,
              missingFiles: failed
            })
        }
      )
      if (Outcome.guards.Reject(outcome)) {
        return json(
          {
            error: {
              type: outcome.errorType,
              message: outcome.message,
              details: outcome.details ?? "",
              extra_info: outcome.extraInfo ?? {}
            },
            node_errors: outcome.nodeErrors ?? {}
          },
          400
        )
      }
      const played = Outcome.guards.Default(outcome) ? Option.none() : Option.some(outcome)
      const picked = Option.isNone(played) ? scenarios(body.prompt) : HashSet.empty<Scenario>()
      if (picks(picked, "BadNode")) {
        return json(
          {
            error: {
              type: "prompt_outputs_failed_validation",
              message: "Prompt outputs failed validation",
              details: "",
              extra_info: {}
            },
            node_errors: {
              "9": {
                errors: [{ type: "required_input_missing", message: "Required input is missing", details: "images" }],
                dependent_outputs: ["9"],
                class_type: "BadNode"
              }
            }
          },
          400
        )
      }
      if (Option.isSome(files) && files.value.refused) {
        return json(
          {
            error: {
              type: "prompt_outputs_failed_validation",
              message: "Prompt outputs failed validation",
              details: files.value.details,
              extra_info: {}
            },
            node_errors: files.value.nodeErrors
          },
          400
        )
      }
      const job: Job = {
        number: number.value,
        promptId,
        clientId: body.client_id,
        prompt: Option.getOrElse(workflow, () => body.prompt),
        scenarios: picked,
        played,
        workflow: Option.getOrElse(workflowMetadata(body), () => ({})),
        extraData,
        outputsToExecute: Option.match(files, { onNone: () => [], onSome: (each) => each.good }),
        failedOutputs: Option.match(files, { onNone: () => [], onSome: (each) => each.failed }),
        createTime
      }
      if (Option.isSome(sent)) {
        yield* Ref.update(state.queued, (all) => [...all, sent.value])
      }
      const remaining = remainingIn(
        yield* SubscriptionRef.updateAndGet(state.prompts, (prompts) => ({
          ...prompts,
          pending: Python.push(prompts.pending, job)
        }))
      )
      yield* sendTo(state, undefined, statusFrame(remaining))
      // A prompt some of whose outputs failed is queued with the report on them.
      return json({
        prompt_id: job.promptId,
        number: job.number,
        node_errors: Option.match(files, { onNone: () => ({}), onSome: (each) => each.nodeErrors })
      })
    })
  ),
  HttpRouter.add(
    "GET",
    "/queue",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { pending, running } = yield* SubscriptionRef.get(state.prompts)
      return json({
        queue_running: Array.map(running, (prompt) => queueItem(prompt)),
        // ComfyUI sends its heap's list, which is not the order prompts run in.
        queue_pending: Array.map(pending.items, (prompt) => queueItem(prompt))
      })
    })
  ),
  HttpRouter.add(
    "POST",
    "/queue",
    Effect.gen(function* () {
      const state = yield* FakeState
      const body = yield* recordPost("/queue", Deletion)
      // As ComfyUI does: it clears the queue, then deletes one pending prompt
      // with each id, the first in the heap's list (`delete_queue_item`).
      // Running prompts stay, and unknown ids are skipped.
      const remaining = remainingIn(
        yield* SubscriptionRef.updateAndGet(state.prompts, (prompts) => ({
          ...prompts,
          pending: Array.reduce(
            body.delete ?? [],
            body.clear === true ? { ...prompts.pending, items: [] } : prompts.pending,
            (heap, promptId) => Python.removeFirst(heap, (job) => job.promptId === promptId)
          )
        }))
      )
      yield* sendTo(state, undefined, statusFrame(remaining))
      return empty()
    })
  ),
  HttpRouter.add(
    "POST",
    "/interrupt",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      const posted = yield* Effect.option(decodeJson(yield* Effect.orDie(request.text)))
      if (Option.isSome(posted)) {
        yield* Ref.update(state.posts, (all) => [...all, { path: "/interrupt", body: posted.value }])
      }
      // ComfyUI reads a body that is not JSON as `{}`, and fails on JSON that
      // is not an object, which has no `get`.
      const body = Option.match(posted, {
        onNone: () => Option.some(Record.empty<string, unknown>()),
        onSome: (value) => decodeObject(value)
      })
      if (Option.isNone(body)) {
        return serverError
      }
      // A `prompt_id` Python takes as true interrupts only that prompt, and
      // only while it runs; without one, whatever runs is interrupted. The
      // fake checks and interrupts in one step, where ComfyUI's route lets go
      // of the queue's lock between the two, so that its interrupt can land
      // on a prompt that started in between.
      const promptId = Option.filter(Record.get(body.value, "prompt_id"), (id) => Python.truthy(id))
      yield* SubscriptionRef.update(state.prompts, (prompts) =>
        Option.match(promptId, {
          onNone: () => true,
          onSome: (id) => Array.some(prompts.running, (job) => job.promptId === id)
        })
          ? { ...prompts, interrupted: true }
          : prompts
      )
      return empty()
    })
  ),
  HttpRouter.add(
    "POST",
    "/free",
    Effect.gen(function* () {
      const state = yield* FakeState
      const body = yield* recordPost("/free", Freeing)
      yield* Ref.update(state.freed, (isAsked) => isAsked || body.free_memory === true)
      return empty()
    })
  ),
  HttpRouter.add(
    "POST",
    "/history",
    Effect.gen(function* () {
      const state = yield* FakeState
      const body = yield* recordPost("/history", Deletion)
      // As ComfyUI does: ids it does not have are skipped.
      yield* SubscriptionRef.update(state.prompts, (prompts) => ({
        ...prompts,
        history:
          body.clear === true ? [] : Array.filter(prompts.history, ([id]) => !Array.contains(body.delete ?? [], id))
      }))
      return empty()
    })
  ),
  HttpRouter.add(
    "GET",
    "/history",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { history } = yield* SubscriptionRef.get(state.prompts)
      // ComfyUI reads `max_items`, then `offset`, with Python's `int()`, which
      // raises on anything else, so aiohttp answers its plain 500.
      return yield* Effect.match(Effect.all([intParam("max_items"), intParam("offset")]), {
        onFailure: () => serverError,
        onSuccess: ([maxItems, offset]) => historyJson(historyPage(history, maxItems, offset))
      })
    })
  ),
  HttpRouter.add(
    "GET",
    "/history/:promptId",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { promptId = "" } = yield* HttpRouter.params
      const { history } = yield* SubscriptionRef.get(state.prompts)
      return historyJson(Array.filter(history, ([id]) => id === promptId))
    })
  ),
  HttpRouter.add("GET", "/view", view),
  HttpRouter.add(
    "POST",
    "/upload/image",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      const raw = new Uint8Array(yield* Effect.orDie(request.arrayBuffer))
      yield* Ref.update(state.uploadBodies, (all) => [...all, new TextDecoder().decode(raw)])
      const parts = yield* Effect.orDie(multipartParts(raw, request.headers))
      const field = (name: string) =>
        Array.findFirst(parts, ({ part }) =>
          Multipart.isField(part) && part.key === name ? Option.some(part.value) : Option.none()
        )
      // ComfyUI takes input when no type is sent, and fails on a type it
      // does not know, before it looks at the image.
      const type = Option.getOrElse(field("type"), () => "input")
      const root = Record.get(comfyFolders, type)
      if (Option.isNone(root)) {
        return serverError
      }
      const image = Array.findFirst(parts, ({ part, content }) =>
        Multipart.isFile(part) && part.key === "image" ? Option.some({ name: part.name, content }) : Option.none()
      )
      if (Option.isNone(image) || image.value.name === "") {
        return empty(400)
      }
      const { name: filename, content } = image.value
      const subfolder = Option.getOrElse(field("subfolder"), () => "")
      // ComfyUI refuses a file that would land outside the folder.
      const folder = Python.resolve(root.value, subfolder)
      if (Option.isNone(Python.within(root.value, Python.resolve(folder, filename)))) {
        return empty(400)
      }
      const overwrite = Option.exists(field("overwrite"), (value) => value === "true" || value === "1")
      const { name, wrote } = yield* Ref.modify(state.images, (stored) => {
        const kept = overwrite ? filename : uploadName(stored, folder, filename, content)
        const path = pathOf(Python.resolve(folder, kept))
        // Not overwriting, ComfyUI settles on a taken name only for the file
        // already there with the same bytes, which it leaves as it is.
        return [
          { name: kept, wrote: overwrite || !Record.has(stored, path) },
          Record.set(stored, path, content)
        ] as const
      })
      if (wrote) {
        yield* AssetRoutes.noteUpload(state.uploaded, pathOf(Python.resolve(folder, name)))
      }
      return yield* uploadAnswer(state, folder, { name, subfolder, type })
    })
  ),
  HttpRouter.add(
    "POST",
    "/upload/mask",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      const raw = new Uint8Array(yield* Effect.orDie(request.arrayBuffer))
      yield* Ref.update(state.uploadBodies, (all) => [...all, new TextDecoder().decode(raw)])
      const parts = yield* Effect.orDie(multipartParts(raw, request.headers))
      const field = (name: string) =>
        Array.findFirst(parts, ({ part }) =>
          Multipart.isField(part) && part.key === name ? Option.some(part.value) : Option.none()
        )
      // The mask is checked and named as `/upload/image` checks and names an image.
      const type = Option.getOrElse(field("type"), () => "input")
      const root = Record.get(comfyFolders, type)
      if (Option.isNone(root)) {
        return serverError
      }
      const image = Array.findFirst(parts, ({ part, content }) =>
        Multipart.isFile(part) && part.key === "image" ? Option.some({ name: part.name, content }) : Option.none()
      )
      if (Option.isNone(image) || image.value.name === "") {
        return empty(400)
      }
      const { name: filename, content } = image.value
      const subfolder = Option.getOrElse(field("subfolder"), () => "")
      const folder = Python.resolve(root.value, subfolder)
      if (Option.isNone(Python.within(root.value, Python.resolve(folder, filename)))) {
        return empty(400)
      }
      const overwrite = Option.exists(field("overwrite"), (value) => value === "true" || value === "1")
      const original = originalPath(field("original_ref"))
      const originalFile = Option.flatten(Result.getSuccess(original))
      // ComfyUI names and writes a mask in one step, as an image. Pillow's work
      // takes effects here, so it runs first, on the original the fake holds,
      // and the step that names and writes starts over if that original
      // changed meanwhile.
      const written = yield* Optimistic.modifyAfter(
        state.images,
        (images) => Option.flatMap(originalFile, (file) => Record.get(images, file)),
        (read) => Effect.transposeOption(Option.map(read, (bytes) => withMaskAlpha(bytes, content))),
        (
          images,
          masked
        ): readonly [
          Result.Result<{ readonly name: string; readonly wrote: boolean }, HttpServerResponse.HttpServerResponse>,
          Readonly<Record<string, Uint8Array>>
        ] => {
          const stored = overwrite ? filename : uploadName(images, folder, filename, content)
          const target = pathOf(Python.resolve(folder, stored))
          // A file with the same bytes as the mask is taken as the mask
          // already uploaded: ComfyUI writes nothing, and reads nothing else.
          const duplicate =
            !overwrite && Option.exists(Record.get(images, target), (bytes) => Bytes.Equivalence(bytes, content))
          if (duplicate) {
            return [Result.succeed({ name: stored, wrote: false }), images]
          }
          if (Result.isFailure(original)) {
            return [Result.fail(original.failure), images]
          }
          if (Option.isNone(masked)) {
            return [Result.succeed({ name: stored, wrote: false }), images]
          }
          // Pillow writes the format the mask's name ends in; the fake writes only PNG.
          if (Option.isNone(masked.value) || !String.endsWith(String.toLowerCase(stored), ".png")) {
            return [Result.fail(serverError), images]
          }
          return [Result.succeed({ name: stored, wrote: true }), Record.set(images, target, masked.value.value)]
        }
      )
      if (Result.isFailure(written)) {
        return written.failure
      }
      const { name, wrote } = written.success
      if (wrote) {
        yield* AssetRoutes.noteUpload(state.uploaded, pathOf(Python.resolve(folder, name)))
      }
      return yield* uploadAnswer(state, folder, { name, subfolder, type })
    })
  )
)

// The rest is here under one address: `/internal` and the static files of
// `/templates`, which ComfyUI has once, `/ws`, which it says stays without
// `/api`, and what it only ever had under `/api`.
const OnceRoutes = Layer.mergeAll(
  AssetRoutes.Routes,
  HttpRouter.add(
    "GET",
    "/internal/logs/raw",
    Effect.gen(function* () {
      const state = yield* FakeState
      yield* Ref.set(state.terminalSized, true)
      return json({ entries: yield* Ref.get(state.logs), size: terminalSize })
    })
  ),
  HttpRouter.add(
    "PATCH",
    "/internal/logs/subscribe",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      const fields = Option.flatMap(yield* Effect.option(decodeJson(yield* Effect.orDie(request.text))), (body) =>
        decodeObject(body)
      )
      const clientId = Option.flatMap(fields, (body) => Record.get(body, "clientId"))
      const enabled = Option.flatMap(fields, (body) => Record.get(body, "enabled"))
      // Python raises on a body that is not JSON or not an object, on a
      // missing key, and on an id a set cannot hold (a list or a dict).
      if (Option.isNone(clientId) || Option.isNone(enabled) || Predicate.isObjectOrArray(clientId.value)) {
        return serverError
      }
      // Only a string names a socket: ComfyUI keeps any other id until it
      // next writes its log, and then drops it.
      if (Predicate.isString(clientId.value)) {
        const id = clientId.value
        const subscribe = Python.truthy(enabled.value)
        yield* SubscriptionRef.update(state.logSubscribers, (ids) =>
          subscribe
            ? Array.contains(ids, id)
              ? ids
              : Array.append(ids, id)
            : Array.filter(ids, (other) => other !== id)
        )
      }
      return empty()
    })
  ),
  HttpRouter.add("GET", "/templates/index.json", json(gallery.index)),
  HttpRouter.add(
    "GET",
    "/templates/:file",
    Effect.map(HttpRouter.params, ({ file = "" }) => {
      const workflow = Record.get(gallery.workflows, file)
      return Option.match(workflow, { onNone: () => json({}, 404), onSome: (body) => json(body) })
    })
  ),
  HttpRouter.add("GET", "/api/workflow_templates", json(gallery.custom)),
  HttpRouter.add(
    "GET",
    "/api/workflow_templates/:module/:file",
    Effect.map(HttpRouter.params, ({ file = "", module = "" }) => {
      const workflow = Record.get(gallery.workflows, `${module}/${file}`)
      return Option.match(workflow, { onNone: () => json({}, 404), onSome: (body) => json(body) })
    })
  ),
  HttpRouter.add(
    "GET",
    "/api/jobs",
    Effect.gen(function* () {
      const state = yield* FakeState
      const statusParam = yield* queryParam("status")
      const sortBy = String.toLowerCase(Option.getOrElse(yield* queryParam("sort_by"), () => "created_at"))
      const sortOrder = String.toLowerCase(Option.getOrElse(yield* queryParam("sort_order"), () => "desc"))
      const statuses = Option.map(
        Option.filter(statusParam, (raw) => raw !== ""),
        (raw) =>
          Array.filterMap(String.split(raw, ","), (part) => {
            const status = String.toLowerCase(String.trim(part))
            return status === "" ? Result.failVoid : Result.succeed(status)
          })
      )
      // As ComfyUI checks them, in this order, each with its own message.
      const invalid = Array.filter(
        Option.getOrElse(statuses, () => []),
        (status) => !Schema.is(ComfySchema.JobStatus)(status)
      )
      if (Array.isReadonlyArrayNonEmpty(invalid)) {
        return json(
          {
            error: `Invalid status value(s): ${Array.join(invalid, ", ")}. Valid values: ${Array.join(ComfySchema.JobStatus.literals, ", ")}`
          },
          400
        )
      }
      if (sortBy !== "created_at" && sortBy !== "execution_duration") {
        return json({ error: "sort_by must be 'created_at' or 'execution_duration'" }, 400)
      }
      if (sortOrder !== "asc" && sortOrder !== "desc") {
        return json({ error: "sort_order must be 'asc' or 'desc'" }, 400)
      }
      const limitParam = yield* queryParam("limit")
      const limit = Option.map(limitParam, (text) => Python.int(text))
      if (Option.isSome(limit) && Option.isNone(limit.value)) {
        return json({ error: "limit must be an integer" }, 400)
      }
      const pageSize = Option.flatten(limit)
      if (Option.exists(pageSize, (size) => size <= 0)) {
        return json({ error: "limit must be a positive integer" }, 400)
      }
      const offsetParam = yield* queryParam("offset")
      const offsetValue = Option.map(offsetParam, (text) => Python.int(text))
      if (Option.isSome(offsetValue) && Option.isNone(offsetValue.value)) {
        return json({ error: "offset must be an integer" }, 400)
      }
      // A negative offset counts as none.
      const offset = Math.max(
        0,
        Option.getOrElse(Option.flatten(offsetValue), () => 0)
      )
      const workflowId = Option.filter(yield* queryParam("workflow_id"), (id) => id !== "")

      const { history, pending, running } = yield* SubscriptionRef.get(state.prompts)
      const wanted = (status: string) =>
        Option.match(statuses, { onNone: () => true, onSome: (all) => Array.contains(all, status) })
      const all = [
        ...(wanted("in_progress") ? Array.map(running, (job) => queuedJob(job, "in_progress")) : []),
        ...(wanted("pending") ? Array.map(pending.items, (job) => queuedJob(job, "pending")) : []),
        ...Array.filter(
          Array.map(history, ([, record]) => historyJob(record)),
          (job) => Option.exists(Record.get(job, "status"), (status) => Predicate.isString(status) && wanted(status))
        )
      ]
      const matching = Option.match(workflowId, {
        onNone: () => all,
        onSome: (id) =>
          Array.filter(all, (job) => Option.exists(Record.get(job, "workflow_id"), (value) => value === id))
      })
      const ascending = Order.mapInput(Order.Number, (job: Readonly<Record<string, unknown>>) =>
        jobSortKey(sortBy, job)
      )
      const sorted = Array.sort(matching, sortOrder === "desc" ? Order.flip(ascending) : ascending)
      const total = sorted.length
      const rest = Array.drop(sorted, offset)
      const jobs = Option.match(pageSize, { onNone: () => rest, onSome: (size) => Array.take(rest, size) })
      return json({
        jobs,
        pagination: { offset, limit: Option.getOrNull(pageSize), total, has_more: offset + jobs.length < total }
      })
    })
  ),
  HttpRouter.add(
    "GET",
    "/api/jobs/:jobId",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { jobId = "" } = yield* HttpRouter.params
      const { history, pending, running } = yield* SubscriptionRef.get(state.prompts)
      const found = Option.firstSomeOf([
        Option.map(
          Array.findFirst(history, ([id]) => id === jobId),
          ([, record]) => historyJobDetail(record)
        ),
        Option.map(
          Array.findFirst(running, (job) => job.promptId === jobId),
          (job) => queuedJob(job, "in_progress")
        ),
        Option.map(
          Array.findFirst(pending.items, (job) => job.promptId === jobId),
          (job) => queuedJob(job, "pending")
        )
      ])
      return Option.match(found, {
        onNone: () => json({ error: "Job not found" }, 404),
        onSome: (job) => json(job)
      })
    })
  ),
  HttpRouter.add(
    "GET",
    "/ws",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const clientId = yield* clientIdOf(yield* queryParam("clientId"))
      yield* serveSocket(clientId, yield* Effect.orDie(request.upgrade))
      return HttpServerResponse.empty()
    })
  )
)

const UnderApi = Layer.effect(
  HttpRouter.HttpRouter,
  Effect.map(HttpRouter.HttpRouter, (router) => router.prefixed("/api"))
)

const Routes = Layer.mergeAll(OnceRoutes, TwiceRoutes, Layer.fresh(TwiceRoutes).pipe(Layer.provide(UnderApi)))

const parseUrl = Option.liftThrowable((url: string) => new URL(url, "http://127.0.0.1"))

// Whether a request queues a prompt: a POST to ComfyUI's `/prompt`.
const queuesPrompt = (request: HttpClientRequest.HttpClientRequest) =>
  request.method === "POST" && Option.exists(parseUrl(request.url), (url) => String.endsWith(url.pathname, "/prompt"))

// Wraps a client so that it fails the way a dropped connection does, for a
// request that queues a prompt with a `DropsRequest` node before it reaches
// the server (the first time for each prompt), or with a `DropsReply` node
// after it was queued.
const losing = Effect.fnUntraced(function* (client: HttpClient.HttpClient) {
  // The prompts whose request was lost once: by prompt id, or by the whole
  // body when it names none, since a client's retry sends the same body.
  const dropped = yield* Ref.make(HashSet.empty<string>())
  const dropsFirstTime = (key: string) =>
    Ref.modify(dropped, (keys) => [!HashSet.has(keys, key), HashSet.add(keys, key)] as const)
  return HttpClient.make((request) =>
    Effect.gen(function* () {
      const body = request.body
      const text = body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(body.body) : ""
      const queued = queuesPrompt(request) ? decodePromptRequest(text) : Option.none()
      const picked = Option.match(queued, {
        onNone: () => HashSet.empty<Scenario>(),
        onSome: (prompt) => scenarios(prompt.prompt)
      })
      const transportError = new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request, description: "connection reset" })
      })
      const key = Option.match(queued, { onNone: () => text, onSome: (prompt) => prompt.prompt_id ?? text })
      if (picks(picked, "DropsRequest") && (yield* dropsFirstTime(key))) {
        return yield* transportError
      }
      const response = yield* client.execute(request)
      if (picks(picked, "DropsReply")) {
        return yield* transportError
      }
      return response
    })
  )
})

// The connection's own client, over TCP with the global `fetch`: the
// caller's `HttpClient`, if any, stays as it is.
const FaultyHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.flatMap(HttpClient.HttpClient, (client) => losing(client))
).pipe(Layer.provide(FetchHttpClient.layer))

const baseUrl = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer
  const address = server.address
  return "port" in address
    ? new URL(`http://127.0.0.1:${address.port}`)
    : yield* Effect.die("the fake ComfyUI must listen on TCP")
})

// A `ComfyConnection` to the fake, through the client that loses requests as
// the `DropsRequest` and `DropsReply` scenarios say. That client is the
// connection's own: the caller's `HttpClient`, if any, stays as it is. It
// does not probe a silent socket: the fake's sockets cannot go half-open, and
// a test that moves a TestClock past `probeAfter` would also pass the probe's
// timeout before the fake could answer, and reconnect for nothing.
const Connection = Layer.unwrap(
  Effect.map(baseUrl, (url) => ComfyConnection.layerWithoutReactivity({ baseUrl: url, probeAfter: false }))
).pipe(Layer.provide(FaultyHttpClient))

// The address of the fake that runs in memory. No request leaves for it:
// `.invalid` names no host.
const memoryUrl = new URL("http://comfyui.invalid")

// The connection's client when the fake runs in memory: Effect's fetch
// client, with a `fetch` that hands each request to the fake's routes as a
// web handler, so a request and its answer are encoded as over TCP (a
// multipart upload too), and losing requests as over TCP.
const MemoryHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const routes = yield* HttpRouter.toHttpEffect(Routes)
    const handler = HttpEffect.toWebHandlerWith<
      FakeServices,
      FakeServices | HttpServerRequest.HttpServerRequest | Scope.Scope
    >(yield* Effect.context<FakeServices>())(routes)
    return yield* losing(
      HttpClient.transformResponse(client, (response) =>
        Effect.provideService(response, FetchHttpClient.Fetch, (input, init) => handler(new Request(input, init)))
      )
    )
  })
).pipe(Layer.provide(FetchHttpClient.layer))

// The connection's `WebSocketConstructor` when the fake runs in memory: each
// socket it makes is one end of a pair, whose other end the fake serves as
// `GET /ws` serves a socket, in a fiber that ends when the socket closes or
// the layer does. A socket to any other path closes before it opens, as one
// whose handshake ComfyUI refuses.
const MemorySockets = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const runFork = yield* FiberSet.makeRuntime<Fake | FakeState>()
    const scheduler = yield* Scheduler.Scheduler
    return Socket.WebSocketConstructor.of((url) => {
      const [client, server] = MemorySocket.pair(scheduler.makeDispatcher())
      const target = Option.filter(Result.getSuccess(Url.fromString(url)), (parsed) => parsed.pathname === "/ws")
      if (Option.isNone(target)) {
        server.close(1006)
        return client
      }
      const sentId = UrlParams.getFirst(UrlParams.fromInput(target.value.searchParams), "clientId")
      runFork(
        Effect.scoped(
          Effect.gen(function* () {
            // The fake hears of the socket after the client has it, as over a network.
            yield* Effect.yieldNow
            const clientId = yield* clientIdOf(sentId)
            // The pair is made already, so the fake closes its end as it stops serving it.
            yield* Effect.addFinalizer(() => Effect.sync(() => server.close(1000)))
            const socket = yield* Socket.fromWebSocket(Effect.succeed(server), { disableReconnects: true })
            yield* Effect.ignore(serveSocket(clientId, socket))
          })
        )
      )
      return client
    })
  })
)

// Not probing a silent socket either, for the reason `Connection` gives.
const MemoryConnection = ComfyConnection.layerWithoutReactivity({ baseUrl: memoryUrl, probeAfter: false }).pipe(
  Layer.provide(Layer.mergeAll(MemoryHttpClient, MemorySockets))
)

// Effect builds a layer once in a program, however many others it is a part
// of, so two fakes would share their routes and their connection. Each is
// built apart from every other, and is one fake wherever it is used. Its
// connection still refreshes the queries of the program, whose `Reactivity`
// is Effect's own.
const apart = <A, E, R>(fake: Layer.Layer<A, E, R>) =>
  Layer.suspend(() => Layer.fresh(fake)).pipe(Layer.provide(Reactivity.layer))

/**
 * The fake ComfyUI and the host, as `layer` serves them, answering as
 * `options` say: with other node classes, model folders, system stats or
 * feature flags, and with `onPrompt` deciding what each prompt does. Two of
 * them in one program need a server each, as from
 * `Layer.fresh(NodeHttpServer.layerTest)`.
 *
 * **Example** (A prompt that runs out of memory)
 *
 * ```ts import.meta.vitest
 * import { NodeHttpServer } from "@effect/platform-node"
 * import { Effect, Layer } from "effect"
 * import { ComfyClient, ComfySchema } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const Fake = FakeComfy.layerWith({
 *   onPrompt: () =>
 *     Effect.succeed(
 *       FakeComfy.Outcome.cases.Fail.make({
 *         nodeId: "3",
 *         exceptionType: "torch.OutOfMemoryError",
 *         message: "CUDA out of memory"
 *       })
 *     )
 * })
 *
 * const Env = ComfyClient.layerFromConnection.pipe(
 *   Layer.provideMerge(Fake),
 *   Layer.provide(NodeHttpServer.layerTest)
 * )
 *
 * const failure = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return yield* Effect.flip(ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img })))
 * })
 *
 * const error = await Effect.runPromise(Effect.provide(failure, Env))
 * error._tag // => "RunFailed"
 * ```
 *
 * @since 0.0.4
 * @category layers
 */
export const layerWith = (
  options: Options
): Layer.Layer<Fake | ComfyConnection.ComfyConnection, never, HttpServer.HttpServer> =>
  apart(
    HttpRouter.serve(Layer.mergeAll(Routes, ComfyHost.layer({ token })), {
      disableListenLog: true,
      disableLogger: true
    }).pipe(
      Layer.provideMerge(Connection),
      Layer.provideMerge(fakeLayer(options)),
      Layer.provide(Socket.layerWebSocketConstructorGlobal)
    )
  )

/**
 * The fake ComfyUI and the host, served by the `HttpServer` the caller
 * provides, plus a `ComfyConnection` to the fake and `Fake`, to look inside
 * it. The server must listen on TCP at 127.0.0.1. `layerClient` needs no
 * server.
 *
 * **Example** (Testing code that runs a workflow, with no ComfyUI running)
 *
 * ```ts import.meta.vitest
 * import { NodeHttpServer } from "@effect/platform-node"
 * import { Effect, Layer } from "effect"
 * import { ComfyClient, ComfySchema } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * // The code under test.
 * const paint = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return ComfySchema.imagesOf(yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img })))
 * })
 *
 * const Env = ComfyClient.layerFromConnection.pipe(
 *   Layer.provideMerge(FakeComfy.layer),
 *   Layer.provide(NodeHttpServer.layerTest)
 * )
 *
 * await Effect.runPromise(Effect.provide(paint, Env)) // => [FakeComfy.outputImage]
 * ```
 *
 * @since 0.0.0
 * @category layers
 */
export const layer: Layer.Layer<Fake | ComfyConnection.ComfyConnection, never, HttpServer.HttpServer> = layerWith({})

/**
 * A `ComfyClient` of the fake ComfyUI, answering as `options` say, with no
 * server: the fake runs in memory, and the client reaches it through a
 * `fetch` that calls its routes and WebSockets whose other end it holds. It
 * reports what it reports over TCP: the same events, outputs and errors. The
 * host is not served, since nothing listens.
 *
 * **Example** (A prompt that shows its progress, then succeeds)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyClient, ComfySchema } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const upscaled = { filename: "upscaled.png", subfolder: "", type: "output" } as const
 *
 * const Fake = FakeComfy.layerClientWith({
 *   onPrompt: () =>
 *     Effect.succeed(
 *       FakeComfy.Outcome.cases.Succeed.make({
 *         progress: { "3": [{ value: 1, max: 2 }, { value: 2, max: 2 }] },
 *         outputs: { "9": { images: [upscaled] } }
 *       })
 *     )
 * })
 *
 * const paint = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return ComfySchema.imagesOf(yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img })))
 * })
 *
 * await Effect.runPromise(Effect.provide(paint, Fake)) // => [{ filename: "upscaled.png", subfolder: "", type: "output" }]
 * ```
 *
 * @since 0.0.4
 * @category layers
 */
export const layerClientWith = (
  options: Options
): Layer.Layer<Fake | ComfyConnection.ComfyConnection | ComfyClient.ComfyClient> =>
  apart(
    ComfyClient.layerFromConnection.pipe(Layer.provideMerge(MemoryConnection), Layer.provideMerge(fakeLayer(options)))
  )

/**
 * A `ComfyClient` of the fake ComfyUI as `layer` serves it, with no server:
 * `layerClientWith` with no options.
 *
 * **Example** (Testing code that runs a workflow, with no server at all)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyClient, ComfySchema } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const paint = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return ComfySchema.imagesOf(yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img })))
 * })
 *
 * await Effect.runPromise(Effect.provide(paint, FakeComfy.layerClient)) // => [FakeComfy.outputImage]
 * ```
 *
 * @since 0.0.4
 * @category layers
 */
export const layerClient: Layer.Layer<Fake | ComfyConnection.ComfyConnection | ComfyClient.ComfyClient> =
  layerClientWith({})

/**
 * The host's RPC WebSocket URL. It reads the fake's address from its
 * `HttpServer`, so give `layer` the server with `Layer.provideMerge`.
 *
 * **Example** (Calling the fake ComfyUI through its host)
 *
 * ```ts import.meta.vitest
 * import { NodeHttpServer, NodeSocket } from "@effect/platform-node"
 * import { Effect, Layer } from "effect"
 * import { ComfyClient } from "effect-comfy"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * const models = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return yield* comfy("ListModels", { folder: "checkpoints" })
 * })
 *
 * const remote = Effect.gen(function* () {
 *   const Host = ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token })
 *   return yield* Effect.provide(models, Host.pipe(Layer.provide(NodeSocket.layerWebSocketConstructor)))
 * })
 *
 * const Fake = FakeComfy.layer.pipe(Layer.provideMerge(NodeHttpServer.layerTest))
 *
 * await Effect.runPromise(Effect.provide(remote, Fake)) // => ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]
 * ```
 *
 * @since 0.0.0
 * @category accessors
 */
export const hostUrl = Effect.map(baseUrl, (url) => `ws://${url.host}/rpc`)
