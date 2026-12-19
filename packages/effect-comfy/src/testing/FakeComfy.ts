/**
 * A fake ComfyUI on a real HTTP server, for tests.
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
 * What a prompt does depends on the class types in its workflow:
 *
 * - `Fails`: a node raises (`execution_error`).
 * - `Interrupted`: the prompt is interrupted (`execution_interrupted`).
 * - `Waits`: the prompt, and those due to run after it, stay queued until the
 *   test calls `release`, or until the prompt is deleted from the queue. One
 *   due to run before it, such as a `front` one, still runs.
 * - `Busy`: the prompt starts, then runs until the test calls `release`
 *   (and succeeds) or ComfyUI is asked to interrupt it, at any time after it
 *   started.
 * - `BadNode`: `POST /prompt` rejects the workflow with a 400. The fake
 *   checks nothing else about a workflow; of the rest of the body, it checks
 *   what ComfyUI does before it validates the workflow: that `float()` takes
 *   its `number`, when it sends one, that there is a workflow, and that a
 *   `prompt_id`, when sent, is a UUID in lowercase.
 * - `DropsRequest`: the `ComfyConnection` that `layer` provides loses the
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
 * `POST /interrupt` interrupts the running prompt (only the one it names,
 * when its `prompt_id` is one Python takes as true, as ComfyUI does), and
 * `POST /queue` deletes pending prompts (one for each id it is sent) or
 * clears them all, so they never run.
 * Every query parameter is read as aiohttp's `query.get` reads it: the first
 * of a repeated one.
 *
 * Its node classes are those of `Samples.objectInfo`, and its model folders
 * are `checkpoints`, which holds the checkpoints `CheckpointLoaderSimple`
 * offers, and `loras` and `vae`, which are empty.
 *
 * It also keeps the user's saved workflows (starting with `savedWorkflows`),
 * which the user data routes read and write as ComfyUI's do, keeps uploaded
 * images, which `GET /view` serves and, once in the input folder itself,
 * `LoadImage` offers (as it offers `cat.png` and `dog.png`, there from the
 * start), and serves a template gallery (`gallery`). Its folders sit where a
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
 * 8-bit PNGs without a palette or interlacing, writes a mask only under a
 * `.png` name, and makes no `preview=` re-encodings: for other images it
 * answers as ComfyUI answers a file Pillow cannot read, with a 500, and it
 * serves the file itself whatever `preview` asks.
 *
 * `GET /api/jobs` and `/api/jobs/{id}` list and describe the queued, running
 * and finished prompts as ComfyUI's `comfy_execution/jobs.py` does, from the
 * same history, with the same filters, sorting, paging and 400s.
 *
 * The same server also serves `ComfyHost` at `/rpc`, with the token `token`,
 * backed by a `ComfyConnection` to the fake itself.
 *
 * It runs on any platform: `layer` needs an `HttpServer`, such as Node's
 * `NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })`, and
 * connects with the global `fetch` and `WebSocket`.
 *
 * @since 0.0.0
 */
import {
  Array,
  Bytes,
  Context,
  Effect,
  Formatter,
  HashSet,
  Latch,
  Layer,
  Option,
  Order,
  Predicate,
  Queue,
  Random,
  Redacted,
  Record,
  Ref,
  Result,
  Schema,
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
  type Headers,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
  Multipart,
  UrlParams
} from "effect/http"
import { Socket } from "effect/socket"
import * as ComfyConnection from "../ComfyConnection.ts"
import * as ComfyHost from "../ComfyHost.ts"
import * as ComfySchema from "../ComfySchema.ts"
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
 * When every saved workflow last changed, in seconds, as ComfyUI sends it.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const savedAt = 1_764_000_000.25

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
      templates: [{ name: "default", title: "Image Generation", description: "Make a picture", mediaType: "image" }]
    }
  ],
  custom: { "comfyui-scaler": ["scale-photo"] },
  workflows: { "default.json": txt2imgEditor, "comfyui-scaler/scale-photo.json": subgraphEditor }
}

const toJson = (value: unknown): string => Formatter.formatJson(value)

/** A text frame `{ type, data }`. */
const frame = (type: string, data: unknown) => toJson({ type, data })

const statusFrame = (queueRemaining: number, sid?: string) =>
  frame("status", {
    status: { exec_info: { queue_remaining: queueRemaining } },
    ...(sid === undefined ? {} : { sid })
  })

// Binary frame type 4: u32 type, u32 metadata length, metadata JSON, image.
const previewFrame = (promptId: string, node: string, workflow: Readonly<Record<string, unknown>>): Uint8Array => {
  const metadata = new TextEncoder().encode(
    toJson({
      ...workflow,
      node_id: node,
      prompt_id: promptId,
      display_node_id: node,
      parent_node_id: null,
      real_node_id: node,
      image_type: "image/jpeg"
    })
  )
  const header = new Uint8Array(8)
  const view = new DataView(header.buffer)
  view.setUint32(0, 4)
  view.setUint32(4, metadata.length)
  return Bytes.concat([header, metadata, previewBytes])
}

interface Job {
  /** ComfyUI's, which orders the queue: a float, which a client may choose. */
  readonly number: number
  readonly promptId: string
  readonly clientId: string | undefined
  readonly prompt: unknown
  /** The scenarios the prompt's nodes pick, which say what the prompt does. */
  readonly scenarios: HashSet.HashSet<Scenario>
  /** What ComfyUI adds to the data of each of the prompt's messages. */
  readonly workflow: Readonly<Record<string, unknown>>
  readonly extraData: Readonly<Record<string, unknown>> | undefined
  readonly outputsToExecute: ReadonlyArray<string> | undefined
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

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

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

const hexDigits = (count: number) =>
  Effect.map(
    Effect.forEach(Array.range(1, count), () => Random.nextIntBetween(0, 15)),
    (digits) =>
      Array.join(
        Array.map(digits, (digit) => digit.toString(16)),
        ""
      )
  )

// A random UUID, as Python's `uuid.uuid4()` makes the ids ComfyUI gives a
// prompt or a socket sent without one: random hex digits, but for the
// version (4) and the variant (8 to b).
const randomUuid = Effect.map(
  Effect.all([hexDigits(8), hexDigits(4), hexDigits(3), Random.nextIntBetween(8, 11), hexDigits(3), hexDigits(12)]),
  ([a, b, c, variant, d, e]) => `${a}-${b}-4${c}-${variant.toString(16)}${d}-${e}`
)

const decodeWorkflowId = Schema.decodeUnknownOption(
  Schema.Struct({
    extra_pnginfo: Schema.Struct({ workflow: Schema.Struct({ id: Schema.NonEmptyString }) })
  })
)

// As ComfyUI's `server.py` does: the body's `workflow_metadata`, when it is
// an object of at most 256 characters of JSON, or else the id of the editor
// workflow the prompt carries.
const workflowMetadata = (body: typeof PromptBody.Type): Readonly<Record<string, unknown>> =>
  Option.getOrElse(
    Option.orElse(
      Option.filter(decodeObject(body.workflow_metadata), (metadata) => toJson(metadata).length <= 256),
      () => Option.map(decodeWorkflowId(body.extra_data), (extra) => ({ workflow_id: extra.extra_pnginfo.workflow.id }))
    ),
    () => ({})
  )

/**
 * The fake's state, for tests to inspect and drive.
 *
 * @since 0.0.0
 * @category services
 */
export class Fake extends Context.Service<
  Fake,
  {
    /** Every JSON body POSTed to the fake, with its path, in order. */
    readonly posts: Ref.Ref<ReadonlyArray<{ readonly path: string; readonly body: unknown }>>
    /** The first text message of each WebSocket client, in order. */
    readonly hellos: Queue.Queue<string>
    /** The class of every `GET /object_info/{class}`, in order. */
    readonly classRequests: Ref.Ref<ReadonlyArray<string>>
    /** The user's data files, by path in the user's folder (`workflows/a.json`). */
    readonly files: Ref.Ref<Readonly<Record<string, unknown>>>
    /** The `comfy-user` header of each user data request, `""` when absent. */
    readonly users: Ref.Ref<ReadonlyArray<string>>
    /** The raw multipart body of the last upload. */
    readonly upload: Ref.Ref<string>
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
}

class FakeState extends Context.Service<FakeState, State>()("effect-comfy/testing/FakeComfy/FakeState") {}

const queueItem = (job: Job) => [job.number, job.promptId, job.prompt, { client_id: job.clientId }, ["9"]]

// Sends a message to the socket of one client, or to every client's.
const sendTo = Effect.fnUntraced(function* (state: State, clientId: string | undefined, message: string | Uint8Array) {
  const sockets = yield* SubscriptionRef.get(state.sockets)
  yield* Effect.forEach(
    Array.filter(sockets, (socket) => socket.current && (clientId === undefined || socket.clientId === clientId)),
    (socket) => Effect.andThen(socket.greeted.await, Effect.ignore(socket.writer.write(message))),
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

// The parts of the paths of ComfyUI's folders, as if it were started in
// `/ComfyUI`, by the `type` that names them.
const outputFolder = ["ComfyUI", "output"]
const inputFolder = ["ComfyUI", "input"]
const comfyFolders: Readonly<Record<string, ReadonlyArray<string>>> = {
  output: outputFolder,
  input: inputFolder,
  temp: ["ComfyUI", "temp"]
}

// The user's data folder: `default`'s, as ComfyUI without `--multi-user` uses.
const userFolder = ["ComfyUI", "user", "default"]

const pathOf = (parts: ReadonlyArray<string>) => `/${Array.join(parts, "/")}`

const FakeLayer = Layer.effectContext(
  Effect.gen(function* () {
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
      images: yield* Ref.make<Readonly<Record<string, Uint8Array>>>({
        [pathOf([...outputFolder, outputImage.filename])]: imageBytes,
        // The images the samples' `LoadImage` offers.
        [pathOf([...inputFolder, "cat.png"])]: imageBytes,
        [pathOf([...inputFolder, "dog.png"])]: imageBytes
      }),
      folders: yield* Ref.make(HashSet.empty<string>()),
      succeeded: yield* Ref.make(HashSet.empty<string>())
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
    const take = SubscriptionRef.modify(state.prompts, (prompts): readonly [Option.Option<Job>, Prompts] => {
      const held = Option.exists(
        Array.head(prompts.pending.items),
        (job) => !prompts.released && picks(job.scenarios, "Waits")
      )
      return Option.match(held ? Option.none() : Python.pop(prompts.pending), {
        onNone: () => [Option.none(), prompts],
        onSome: ([job, pending]) => [
          Option.some(job),
          { ...prompts, pending, running: [job], interrupted: false, lastNode: Option.none() }
        ]
      })
    })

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
      const nodeState = (value: number, max: number) =>
        sendOrBroadcast("progress_state", {
          prompt_id: promptId,
          nodes: {
            "3": {
              value,
              max,
              state: "running",
              node_id: "3",
              prompt_id: promptId,
              display_node_id: "3",
              parent_node_id: null,
              real_node_id: "3"
            }
          }
        })
      // A node starts: ComfyUI tells the prompt's client, and keeps the node to
      // tell that client again should it reconnect.
      const executing = (node: string) =>
        job.clientId === undefined
          ? Effect.void
          : Effect.andThen(
              SubscriptionRef.update(state.prompts, (prompts) => ({ ...prompts, lastNode: Option.some(node) })),
              send("executing", { node, display_node: node, prompt_id: promptId })
            )
      const output = { images: [outputImage] }

      // `execute_async` forgets the node as it ends, then `task_done` writes
      // the history and updates the queue, then the worker tells the client
      // the prompt is over.
      const finish = Effect.fnUntraced(function* (
        outputs: Record<string, unknown>,
        status: { readonly status_str: string; readonly completed: boolean }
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
            meta: {}
          })
        }))
        yield* broadcastStatus
        yield* send("executing", { node: null, prompt_id: promptId })
      })

      yield* record("execution_start", { prompt_id: promptId, timestamp })
      // A prompt that ran before is cached whole: ComfyUI runs nothing and
      // sends the outputs it kept.
      const key = toJson(job.prompt)
      if (HashSet.has(yield* Ref.get(state.succeeded), key)) {
        const nodes = Option.match(decodeObject(job.prompt), { onNone: () => [], onSome: (all) => Record.keys(all) })
        yield* record("execution_cached", { nodes, prompt_id: promptId, timestamp })
        yield* send("executed", { node: "9", display_node: "9", output, prompt_id: promptId })
        yield* sendOrBroadcast("progress_state", {
          prompt_id: promptId,
          nodes: {
            "9": {
              value: 1,
              max: 1,
              state: "finished",
              node_id: "9",
              prompt_id: promptId,
              display_node_id: "9",
              parent_node_id: null,
              real_node_id: "9"
            }
          }
        })
        yield* record("execution_success", { prompt_id: promptId, timestamp })
        yield* finish({ "9": output }, succeededStatus)
        return
      }
      yield* record("execution_cached", { nodes: ["4"], prompt_id: promptId, timestamp })
      yield* executing("3")
      yield* nodeState(0, 1)

      if (picks(job.scenarios, "Fails")) {
        const err: StoredError = {
          node_id: "3",
          node_type: "KSampler",
          exception_message: "CUDA out of memory",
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
      yield* sendOrBroadcast("progress", { value: 1, max: 2, prompt_id: promptId, node: "3" })
      yield* nodeState(1, 2)

      if (picks(job.scenarios, "Interrupted") || (picks(job.scenarios, "Busy") && (yield* busy))) {
        yield* record(
          "execution_interrupted",
          { prompt_id: promptId, node_id: "3", node_type: "KSampler", executed: ["4"], timestamp },
          (type, data) => sendOrBroadcast(type, data)
        )
        yield* finish({}, failedStatus)
        return
      }
      yield* sendTo(state, job.clientId, previewFrame(promptId, "3", job.workflow))
      yield* sendOrBroadcast("progress", { value: 2, max: 2, prompt_id: promptId, node: "3" })
      yield* executing("9")
      yield* send("executed", { node: "9", display_node: "9", output, prompt_id: promptId })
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
      posts: yield* Ref.make<ReadonlyArray<{ readonly path: string; readonly body: unknown }>>([]),
      hellos: yield* Queue.unbounded<string>(),
      classRequests: yield* Ref.make<ReadonlyArray<string>>([]),
      files: yield* Ref.make(Record.mapKeys(savedWorkflows, (path) => `workflows/${path}`)),
      users: yield* Ref.make<ReadonlyArray<string>>([]),
      upload: yield* Ref.make(""),
      release: SubscriptionRef.update(state.prompts, (prompts) => ({ ...prompts, released: true })),
      dropSockets: Effect.gen(function* () {
        const sockets = yield* SubscriptionRef.getAndSet(state.sockets, [])
        yield* Effect.forEach(sockets, (socket) => Effect.ignore(socket.writer.write(new Socket.CloseEvent(1001))), {
          discard: true
        })
      }),
      clients: Stream.map(SubscriptionRef.changes(state.sockets), (sockets) =>
        Array.map(sockets, (socket) => socket.clientId)
      )
    })
    return Context.make(Fake, fake).pipe(Context.add(FakeState, state))
  })
)

// A value as Python's `json.dumps` writes it, as ComfyUI answers: JSON, but
// for the floats JSON has no words for, which it writes as `NaN`, `Infinity`
// and `-Infinity` (so a strict parser fails on them, as on ComfyUI's), and
// for -0.0, which it keeps.
const dumps = (value: unknown): string =>
  Predicate.isNumber(value)
    ? Number.isNaN(value)
      ? "NaN"
      : value === Infinity
        ? "Infinity"
        : value === -Infinity
          ? "-Infinity"
          : Object.is(value, -0)
            ? "-0.0"
            : toJson(value)
    : Array.isArray(value)
      ? `[${Array.join(
          Array.map(value, (item) => (item === undefined ? "null" : dumps(item))),
          ","
        )}]`
      : Predicate.isObject(value)
        ? `{${Array.join(
            Array.filterMap(Record.toEntries(value), ([key, item]) =>
              item === undefined ? Result.failVoid : Result.succeed(`${toJson(key)}:${dumps(item)}`)
            ),
            ","
          )}}`
        : toJson(value)

const json = (body: unknown, status = 200) =>
  HttpServerResponse.text(dumps(body), { status, contentType: "application/json" })

// Prompt ids are UUIDs, never integer-like, so an object keeps their order.
const toLegacyHistory = (record: HistoryRecord) => ({
  prompt: queueItem(record.job),
  outputs: record.outputs,
  status: record.status,
  meta: record.meta
})

const historyJson = (entries: History) =>
  json(Record.fromEntries(Array.map(entries, ([id, record]) => [id, toLegacyHistory(record)] as const)))

// The `extra_data` ComfyUI keeps with a prompt: what the client sent, its
// client id, and the time it was queued, which `POST /prompt` adds.
const extraDataOf = (job: Job): Readonly<Record<string, unknown>> => ({
  ...job.extraData,
  ...(job.clientId === undefined ? {} : { client_id: job.clientId }),
  create_time: job.createTime
})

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

const previewableMediaTypes = HashSet.make("images", "video", "audio", "3d", "text")
const threeDExtensions = [".obj", ".fbx", ".gltf", ".glb", ".usdz"]
const textExtensions = [".txt", ".md", ".json"]
const endsWithAny = (name: string, extensions: ReadonlyArray<string>) =>
  Array.some(extensions, (extension) => String.endsWith(extension)(String.toLowerCase(name)))
const stringAt = (item: Readonly<Record<string, unknown>>, key: string): string =>
  Option.getOrElse(
    Option.filter(Record.get(item, key), (value) => Predicate.isString(value)),
    () => ""
  )

// `normalize_output_item`: a 3D file named by a string becomes a file; any
// other string, and `None`, is no item.
const outputItem = (item: unknown): Option.Option<Readonly<Record<string, unknown>>> =>
  Predicate.isString(item)
    ? endsWithAny(item, threeDExtensions)
      ? Option.some({ filename: item, type: "output", subfolder: "", mediaType: "3d" })
      : Option.none()
    : decodeObject(item)

// `is_previewable` and `is_text_preview`.
const isPreviewable = (mediaType: string, item: Readonly<Record<string, unknown>>) => {
  const format = stringAt(item, "format")
  const filename = stringAt(item, "filename")
  return (
    HashSet.has(previewableMediaTypes, mediaType) ||
    String.startsWith("video/")(format) ||
    String.startsWith("audio/")(format) ||
    endsWithAny(filename, threeDExtensions) ||
    endsWithAny(filename, textExtensions)
  )
}
const isTextPreview = (mediaType: string, item: Readonly<Record<string, unknown>>) =>
  mediaType === "text" || endsWithAny(stringAt(item, "filename"), textExtensions)

// Each node's lists of output items, leaving out `animated`, a flag.
const outputLists = (outputs: Readonly<Record<string, unknown>>) =>
  Array.flatMap(Record.toEntries(outputs), ([nodeId, nodeOutputs]) =>
    Option.match(decodeObject(nodeOutputs), {
      onNone: () => [],
      onSome: (lists) =>
        Array.filterMap(Record.toEntries(lists), ([mediaType, items]) =>
          mediaType !== "animated" && Array.isArray(items)
            ? Result.succeed({ nodeId, mediaType, items })
            : Result.failVoid
        )
    })
  )

// `get_outputs_summary` and `count_previewable_outputs`: how many output
// items there are, how many the editor can show, and the one it shows: a
// saved visual output first, then any visual one, then a saved text file,
// then text.
const outputsSummary = (outputs: Readonly<Record<string, unknown>>) => {
  let count = 0
  let previewable = 0
  let output: Option.Option<Readonly<Record<string, unknown>>> = Option.none()
  let visual: Option.Option<Readonly<Record<string, unknown>>> = Option.none()
  let textFile: Option.Option<Readonly<Record<string, unknown>>> = Option.none()
  let text: Option.Option<Readonly<Record<string, unknown>>> = Option.none()
  for (const { items, mediaType, nodeId } of outputLists(outputs)) {
    for (const raw of items) {
      const item = outputItem(raw)
      if (Option.isNone(item)) {
        // Text is the preview of last resort, cut to 1024 characters.
        if (mediaType === "text" && Option.isNone(output) && Option.isNone(text) && Predicate.isString(raw)) {
          const characters = Array.fromIterable(raw)
          text = Option.some({
            content: Array.join(Array.take(characters, 1024), ""),
            ...(characters.length > 1024 ? { truncated: true } : {}),
            nodeId,
            mediaType
          })
        }
        continue
      }
      count += 1
      if (!isPreviewable(mediaType, item.value)) {
        continue
      }
      previewable += 1
      if (Option.isSome(output)) {
        continue
      }
      const enriched = { ...item.value, nodeId, ...(Record.has(item.value, "mediaType") ? {} : { mediaType }) }
      if (isTextPreview(mediaType, item.value)) {
        textFile = Option.orElse(textFile, () => Option.some(enriched))
      } else if (Option.exists(Record.get(item.value, "type"), (type) => type === "output")) {
        output = Option.some(enriched)
      } else {
        visual = Option.orElse(visual, () => Option.some(enriched))
      }
    }
  }
  const preview = Option.firstSomeOf([output, visual, textFile, text])
  return { count, previewable, preview: Option.getOrUndefined(preview) }
}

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
  const summary = outputsSummary(record.outputs)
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
                      Option.getOrElse(Predicate.isString(item) ? outputItem(item) : Option.none(), () => item)
                    )
              )
        )
    })
  ),
  execution_status: record.status,
  execution_meta: record.meta,
  workflow: { prompt: record.job.prompt, extra_data: extraDataOf(record.job) }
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

// ComfyUI answers a missing thing, and what only changes its state, with no body.
const empty = (status = 200) => HttpServerResponse.empty({ status })

// What aiohttp answers when a handler raises.
const serverError = HttpServerResponse.text("500 Internal Server Error\n\nServer got itself in trouble", {
  status: 500
})

const requestJson = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
  Effect.flatMap(request.text, (text) => decodeJson(text))
)

// Notes a POSTed JSON body in `posts`, then decodes it.
const recordPost = <A>(path: string, schema: Schema.Decoder<A>) =>
  requestJson.pipe(
    Effect.tap((body) => Effect.flatMap(Fake, (fake) => Ref.update(fake.posts, (all) => [...all, { path, body }]))),
    Effect.flatMap((body) => Schema.decodeUnknownEffect(schema)(body)),
    Effect.orDie
  )

const recordUser = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const fake = yield* Fake
  yield* Ref.update(fake.users, (all) => [...all, request.headers["comfy-user"] ?? ""])
})

// The folders a user data path is in, from the top, without the user's own:
// `a` and `a/b` for `a/b/c.json`.
const foldersOf = (path: string): ReadonlyArray<string> => {
  const parts = Array.dropRight(String.split(path, "/"), 1)
  return Array.map(parts, (_, i) => Array.join(Array.take(parts, i + 1), "/"))
}

const nameOf = (path: string) => Option.getOrElse(Array.last(String.split(path, "/")), () => path)

// The user's data as the routes see it: the files, and the folders, both
// those ComfyUI made and those the files are in.
interface UserData {
  readonly files: Readonly<Record<string, unknown>>
  readonly folders: HashSet.HashSet<string>
}

const userData = Effect.gen(function* () {
  const files = yield* Ref.get((yield* Fake).files)
  const made = yield* Ref.get((yield* FakeState).folders)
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
      String.startsWith(prefix)(file) ? Result.succeed(String.slice(prefix.length)(file)) : Result.failVoid
    ),
    (path) => {
      const parts = String.split(path, "/")
      return (recurse || parts.length === 1) && !Array.some(parts, (part) => String.startsWith(".")(part))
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
      Order.mapInput(Python.strOrder, (path: string) => nameOf(path))
    )
  const folders = byName(data.folders)
  return [
    ...Array.map(folders, (path): Listed => ({ name: nameOf(path), path, type: "directory" })),
    ...Array.map(byName(Record.keys(data.files)), (path): Listed => ({
      name: nameOf(path),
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

// A file's details, as `full_info=true` asks for, `modified` in milliseconds.
const fileInfo = (path: string) => ({ path, size: 100, modified: savedAt * 1000, created: savedAt * 1000 })

// A query parameter, as aiohttp's `request.query.get` reads it: the first
// value of a repeated one.
const queryParam = (name: string) =>
  Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
    Option.flatMap(HttpServerRequest.toURL(request), (url) =>
      UrlParams.getFirst(UrlParams.fromInput(url.searchParams), name)
    )
  )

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
      String.endsWith(`[${type}]`)(name)
        ? Option.some([String.slice(0, -type.length - 3)(name), Option.some(folder)] as const)
        : Option.none()
    ),
    () => [name, Option.none()] as const
  )

const OriginalRef = Schema.fromJsonString(
  Schema.Struct({
    filename: Schema.String,
    type: Schema.optional(Schema.Unknown),
    subfolder: Schema.optional(Schema.String)
  })
)
const decodeOriginalRef = Schema.decodeUnknownOption(OriginalRef)

/**
 * What ComfyUI's `/upload/mask` writes as the mask `name`: the original that
 * `original_ref` names, in RGBA, with the alpha of `mask`. A missing or
 * unreadable `original_ref`, an original of a type ComfyUI does not have, or
 * an image Pillow cannot read, makes a 500. An original whose name is empty
 * or climbs out of its folder, in a subfolder outside it, or not there at
 * all, makes nothing to write, and the upload still answers 200: ComfyUI
 * ignores what the function that writes a mask returns.
 */
const maskedOriginal = Effect.fnUntraced(function* (
  originalRef: Option.Option<string>,
  stored: Readonly<Record<string, Uint8Array>>,
  mask: Uint8Array,
  name: string
): Effect.fn.Return<Result.Result<Option.Option<Uint8Array>, HttpServerResponse.HttpServerResponse>> {
  const ref = Option.flatMap(originalRef, (text) => decodeOriginalRef(text))
  if (Option.isNone(ref)) {
    return Result.fail(serverError)
  }
  const [filename, annotated] = annotatedFilepath(ref.value.filename)
  if (filename === "" || String.startsWith("/")(filename) || String.includes("..")(filename)) {
    return Result.succeed(Option.none())
  }
  // A `type` sent as null is not left out: Python looks up `None`.
  const type = ref.value.type === undefined ? "output" : ref.value.type
  const folder = Option.orElse(annotated, () =>
    Predicate.isString(type) ? Record.get(comfyFolders, type) : Option.none()
  )
  // For a type it does not have, ComfyUI joins `None` to the name, and raises.
  if (Option.isNone(folder)) {
    return Result.fail(serverError)
  }
  const subfolder = ref.value.subfolder ?? ""
  const parts = Python.resolve(folder.value, subfolder)
  const directory = subfolder === "" ? Option.some(folder.value) : Option.as(Python.within(folder.value, parts), parts)
  if (Option.isNone(directory)) {
    return Result.succeed(Option.none())
  }
  // Unlike `/view`, ComfyUI keeps the whole name here, `/`s and all.
  const original = Record.get(stored, pathOf(Python.resolve(directory.value, filename)))
  if (Option.isNone(original)) {
    return Result.succeed(Option.none())
  }
  // Pillow writes the format the mask's name ends in; the fake writes only PNG.
  if (!String.endsWith(".png")(String.toLowerCase(name))) {
    return Result.fail(serverError)
  }
  const originalImage = yield* Png.decode(original.value)
  const maskImage = yield* Png.decode(mask)
  const masked = Option.flatMap(Option.all([originalImage, maskImage]), ([image, alpha]) =>
    Png.withAlphaOf(image, alpha)
  )
  if (Option.isNone(masked)) {
    return Result.fail(serverError)
  }
  return Result.succeed(Option.some(yield* Png.encode(masked.value)))
})

// Python's `os.path.splitext` of a file name: the part before its last `.`,
// and the rest, but no extension when only dots come before that `.`.
const splitext = (name: string): readonly [root: string, extension: string] =>
  Option.match(
    Option.filter(
      String.lastIndexOf(".")(name),
      (dot) => !String.includes("/")(String.slice(dot)(name)) && !/^\.*$/u.test(nameOf(String.slice(0, dot)(name)))
    ),
    {
      onNone: () => [name, ""] as const,
      onSome: (dot) => [String.slice(0, dot)(name), String.slice(dot)(name)] as const
    }
  )

// As ComfyUI's `image_upload` names a file it is not told to overwrite: the
// name it was sent, or `name (1).png` and so on past the files already in the
// folder, stopping at a file with the same bytes, which it keeps.
const uploadName = (
  stored: Readonly<Record<string, Uint8Array>>,
  folder: ReadonlyArray<string>,
  filename: string,
  content: Uint8Array
): string => {
  const [root, extension] = splitext(filename)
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

// The choices of `LoadImage`, which ComfyUI lists each time it lists the
// node classes: the files in the input folder itself, not in a folder below
// it, that `filter_files_content_types` takes for images, by the text after
// their last `.`, sorted as Python sorts text.
const inputImages = (stored: Readonly<Record<string, Uint8Array>>): ReadonlyArray<string> => {
  const folder = `${pathOf(inputFolder)}/`
  const names = Array.filterMap(Record.keys(stored), (path) => {
    const name = String.slice(folder.length)(path)
    const extension = String.toLowerCase(Option.getOrElse(Array.last(String.split(name, ".")), () => ""))
    return String.startsWith(folder)(path) &&
      !String.includes("/")(name) &&
      String.includes(".")(name) &&
      HashSet.has(imageExtensions, extension)
      ? Result.succeed(name)
      : Result.failVoid
  })
  return Array.sort(names, Python.strOrder)
}

// The parts of a multipart body, each with its bytes when it is a file. As
// in ComfyUI, a part with a file name is a file, whatever its type.
const multipartParts = (raw: Uint8Array, headers: Headers.Headers) =>
  Stream.succeed(raw).pipe(
    Stream.pipeThroughChannel(Multipart.makeChannel(headers)),
    Stream.mapEffect((part) =>
      Effect.map(Multipart.isFile(part) ? part.contentEffect : Effect.succeed(new Uint8Array()), (content) => ({
        part,
        content
      }))
    ),
    Stream.runCollect,
    Effect.provideService(Multipart.FieldMimeTypes, [])
  )

const decodeFeatureFlags = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.Literal("feature_flags") }))
)
const isFeatureFlags = (message: string) => Option.isSome(decodeFeatureFlags(message))

// The node classes as `GET /object_info` sends them: the samples', with
// `LoadImage` offering the images in the input folder now, as ComfyUI calls
// `LoadImage.INPUT_TYPES` on each request.
const nodeClasses = Effect.gen(function* () {
  const state = yield* FakeState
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
// `GET /models/{folder}` lists. The checkpoints are those the samples'
// `CheckpointLoaderSimple` offers, as ComfyUI lists the same folder for both.
const modelFolders: Readonly<Record<string, ReadonlyArray<string>>> = {
  checkpoints: ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"],
  loras: [],
  vae: []
}

const Routes = Layer.mergeAll(
  HttpRouter.add("GET", "/system_stats", json(systemStats)),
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
      const fake = yield* Fake
      yield* Ref.update(fake.classRequests, (all) => [...all, nodeClass])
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
  HttpRouter.add("GET", "/features", json(serverFeatures)),
  HttpRouter.add("GET", "/users", json({ storage: "server", migrated: true })),
  HttpRouter.add("GET", "/settings", json({ "Comfy.TutorialCompleted": true })),
  HttpRouter.add("GET", "/models", json(Record.keys(modelFolders))),
  HttpRouter.add(
    "GET",
    "/models/:folder",
    Effect.map(HttpRouter.params, ({ folder = "" }) =>
      Option.match(Record.get(modelFolders, folder), {
        onNone: () => empty(404),
        onSome: (files) => json(files)
      })
    )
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
      const files = yield* Ref.get((yield* Fake).files)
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
      yield* Ref.update((yield* Fake).files, (saved) => Record.set(saved, path.success, body))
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
      const { files } = yield* Fake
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
          ? nameOf(from.success)
          : `${to.success}/${nameOf(from.success)}`
      if (target !== to.success && exists(data, target)) {
        return serverError
      }
      yield* Ref.set(files, Record.set(Record.remove(data.files, from.success), target, moved.value))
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
      yield* Ref.update((yield* Fake).files, (saved) => Record.remove(saved, path.success))
      return HttpServerResponse.empty({ status: 204 })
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
    "POST",
    "/prompt",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      const fake = yield* Fake
      const text = yield* Effect.orDie(request.text)
      const posted = yield* Effect.orDie(decodeJson(text))
      const body = yield* Effect.orDie(Schema.decodeUnknownEffect(PromptBody)(posted))
      yield* Ref.update(fake.posts, (all) => [...all, { path: "/prompt", body: posted }])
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
      const picked = scenarios(body.prompt)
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
      const createdSeq = yield* Ref.get(state.counter)
      const job: Job = {
        number: number.value,
        promptId: isJobId(body.prompt_id) ? body.prompt_id : yield* randomUuid,
        clientId: body.client_id,
        prompt: body.prompt,
        scenarios: picked,
        workflow: workflowMetadata(body),
        extraData: Option.getOrUndefined(decodeObject(body.extra_data)),
        outputsToExecute: body.partial_execution_targets,
        createTime: 1_700_000_000_000 + createdSeq * 1000
      }
      const remaining = remainingIn(
        yield* SubscriptionRef.updateAndGet(state.prompts, (prompts) => ({
          ...prompts,
          pending: Python.push(prompts.pending, job)
        }))
      )
      yield* sendTo(state, undefined, statusFrame(remaining))
      return json({ prompt_id: job.promptId, number: job.number, node_errors: {} })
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
      const fake = yield* Fake
      const posted = yield* Effect.option(decodeJson(yield* Effect.orDie(request.text)))
      if (Option.isSome(posted)) {
        yield* Ref.update(fake.posts, (all) => [...all, { path: "/interrupt", body: posted.value }])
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
  HttpRouter.add("POST", "/free", Effect.as(recordPost("/free", Schema.Unknown), empty())),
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
    "/view",
    Effect.gen(function* () {
      const state = yield* FakeState
      const requested = yield* queryParam("filename")
      // ComfyUI answers a request that names no file with a 404.
      if (Option.isNone(requested)) {
        return empty(404)
      }
      // A name that is a hash: the fake has no assets, as ComfyUI without
      // `--enable-assets`, which then finds no file by its hash.
      if (String.startsWith("blake3:")(requested.value)) {
        return empty(404)
      }
      const [filename, annotated] = annotatedFilepath(requested.value)
      // As ComfyUI does: an empty name, or one that could climb out of its
      // folder, or a folder type it does not have, is a bad request.
      if (filename === "" || String.startsWith("/")(filename) || String.includes("..")(filename)) {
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
      const file = pathOf([...directory.value, nameOf(filename)])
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
        return HttpServerResponse.uint8Array(stored.value, { contentType: "image/png" })
      }
      const image = yield* Png.decode(stored.value)
      if (Option.isNone(image)) {
        return serverError
      }
      return HttpServerResponse.uint8Array(yield* Png.encode(remake.value(image.value)), { contentType: "image/png" })
    })
  ),
  HttpRouter.add(
    "POST",
    "/upload/image",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const fake = yield* Fake
      const state = yield* FakeState
      const raw = new Uint8Array(yield* Effect.orDie(request.arrayBuffer))
      yield* Ref.set(fake.upload, new TextDecoder().decode(raw))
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
      const name = yield* Ref.modify(state.images, (stored) => {
        const kept = overwrite ? filename : uploadName(stored, folder, filename, content)
        return [kept, Record.set(stored, pathOf(Python.resolve(folder, kept)), content)] as const
      })
      return json({ name, subfolder, type })
    })
  ),
  HttpRouter.add(
    "POST",
    "/upload/mask",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const fake = yield* Fake
      const state = yield* FakeState
      const raw = new Uint8Array(yield* Effect.orDie(request.arrayBuffer))
      yield* Ref.set(fake.upload, new TextDecoder().decode(raw))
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
      const stored = yield* Ref.get(state.images)
      const name = overwrite ? filename : uploadName(stored, folder, filename, content)
      const target = pathOf(Python.resolve(folder, name))
      // A file with the same bytes as the mask is taken as the mask already
      // uploaded, and nothing is written.
      const duplicate =
        !overwrite && Option.exists(Record.get(stored, target), (bytes) => Bytes.Equivalence(bytes, content))
      if (!duplicate) {
        const written = yield* maskedOriginal(field("original_ref"), stored, content, name)
        if (Result.isFailure(written)) {
          return written.failure
        }
        if (Option.isSome(written.success)) {
          const bytes = written.success.value
          yield* Ref.update(state.images, (images) => Record.set(images, target, bytes))
        }
      }
      return json({ name, subfolder, type })
    })
  ),
  HttpRouter.add(
    "GET",
    "/ws",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const state = yield* FakeState
      const fake = yield* Fake
      // ComfyUI makes a client id, `uuid.uuid4().hex`, for a socket that sends none.
      const clientId = yield* Option.match(
        Option.filter(yield* queryParam("clientId"), (id) => id !== ""),
        {
          onNone: () => Effect.map(randomUuid, (id) => String.replaceAll("-", "")(id)),
          onSome: (id) => Effect.succeed(id)
        }
      )
      const socket = yield* Effect.orDie(request.upgrade)
      const writer = yield* socket.writer
      const reader = yield* Effect.orDie(socket.reader)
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
        Option.flatMap(yield* Effect.option(reader.pull), (chunk) => Array.head(chunk)),
        (message) => Predicate.isString(message)
      )
      if (Option.isSome(hello)) {
        yield* Queue.offer(fake.hellos, hello.value)
        // ComfyUI answers a client's first message, its feature flags, with its own.
        if (isFeatureFlags(hello.value)) {
          yield* writer.write(frame("feature_flags", serverFeatures))
        }
      }
      yield* Effect.ignore(Effect.forever(reader.pull))
      return HttpServerResponse.empty()
    })
  )
)

const parseUrl = Option.liftThrowable((url: string) => new URL(url, "http://127.0.0.1"))

// Whether a request queues a prompt: a POST to ComfyUI's `/prompt`.
const queuesPrompt = (request: HttpClientRequest.HttpClientRequest) =>
  request.method === "POST" && Option.exists(parseUrl(request.url), (url) => String.endsWith("/prompt")(url.pathname))

// Fails the way a dropped connection does, for a request that queues a prompt
// with a `DropsRequest` node before it reaches the server (the first time for
// each prompt), or with a `DropsReply` node after it was queued.
const FaultyHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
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
).pipe(Layer.provide(Layer.fresh(FetchHttpClient.layer)))

const baseUrl = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer
  const address = server.address
  return "port" in address
    ? new URL(`http://127.0.0.1:${address.port}`)
    : yield* Effect.die("the fake ComfyUI must listen on TCP")
})

// A `ComfyConnection` to the fake, through the client that loses requests as
// the `DropsRequest` and `DropsReply` scenarios say. That client is the
// connection's own: the caller's `HttpClient`, if any, stays as it is.
const Connection = Layer.unwrap(Effect.map(baseUrl, (url) => ComfyConnection.layer({ baseUrl: url }))).pipe(
  Layer.provide(FaultyHttpClient)
)

/**
 * The fake ComfyUI and the host, served by the `HttpServer` the caller
 * provides, plus a `ComfyConnection` to the fake and `Fake`, to look inside
 * it. The server must listen on TCP at 127.0.0.1.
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
export const layer: Layer.Layer<Fake | ComfyConnection.ComfyConnection, never, HttpServer.HttpServer> =
  HttpRouter.serve(Layer.mergeAll(Routes, ComfyHost.layer({ token })), {
    disableListenLog: true,
    disableLogger: true
  }).pipe(
    Layer.provideMerge(Connection),
    Layer.provideMerge(FakeLayer),
    Layer.provide(Socket.layerWebSocketConstructorGlobal)
  )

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
