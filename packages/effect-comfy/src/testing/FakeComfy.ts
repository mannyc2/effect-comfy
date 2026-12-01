/**
 * A fake ComfyUI on a real HTTP server, for tests.
 *
 * It answers the REST endpoints the handlers use and runs queued prompts one
 * at a time, sending the WebSocket messages ComfyUI sends, in ComfyUI's order
 * and shapes (checked against ComfyUI 892d255: `server.py`, `execution.py`,
 * `main.py`, `comfy_execution/progress.py`, and against what ComfyUI 0.46.0
 * answered when recorded, in `test/recorded/FakeConformance.test.ts`). A
 * prompt's events go only to the socket whose client id queued it, with the
 * prompt's workflow metadata in their data; `status` goes to every socket. A
 * client whose first message is its `feature_flags` gets the server's.
 *
 * What a prompt does depends on the class types in its workflow:
 *
 * - `Fails`: a node raises (`execution_error`).
 * - `Interrupted`: the prompt is interrupted (`execution_interrupted`).
 * - `Waits`: the prompt, and those queued after it, stay queued until the
 *   test calls `release`, or until the prompt is deleted from the queue.
 * - `Busy`: the prompt starts, then runs until the test calls `release`
 *   (and succeeds) or ComfyUI is asked to interrupt it.
 * - `BadNode`: `POST /prompt` rejects the workflow with a 400. The fake
 *   checks nothing else about a workflow; of the rest of the body, it checks
 *   what ComfyUI does before it validates the workflow: that there is one,
 *   and that a `prompt_id`, when sent, is a UUID in lowercase.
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
 * `POST /interrupt` interrupts the running prompt (only the one named, when
 * the body names one, as ComfyUI does), and `POST /queue` deletes pending
 * prompts (one for each id it is sent) or clears them all, so they never run.
 * Every query parameter is read as aiohttp's `query.get` reads it: the first
 * of a repeated one.
 *
 * It also keeps the user's saved workflows (starting with `savedWorkflows`),
 * which the user data routes read and write as ComfyUI's do, keeps uploaded
 * images, which `GET /view` serves, and serves a template gallery
 * (`gallery`).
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
  Deferred,
  Effect,
  HashSet,
  Latch,
  Layer,
  Option,
  Predicate,
  Queue,
  Random,
  Redacted,
  Record,
  Ref,
  Result,
  Schema,
  SchemaGetter,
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
import type * as ComfySchema from "../ComfySchema.ts"
import * as ComfyConnection from "../ComfyConnection.ts"
import * as ComfyHost from "../ComfyHost.ts"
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
 * The bytes `GET /view` serves for `ComfyUI_00001_.png`.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const imageBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9])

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

// oxlint-disable-next-line effecttsgo/global-json -- the fixtures are plain values this file controls, so stringifying cannot throw
const toJson = (value: unknown): string => JSON.stringify(value)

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
  /** Unique to the job, unlike its prompt id, which a client may send twice. */
  readonly number: number
  readonly promptId: string
  readonly clientId: string | undefined
  readonly prompt: unknown
  /** The scenarios the prompt's nodes pick, which say what the prompt does. */
  readonly scenarios: HashSet.HashSet<Scenario>
  /** What ComfyUI adds to the data of each of the prompt's messages. */
  readonly workflow: Readonly<Record<string, unknown>>
}

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

// A `POST /queue` or `POST /history` body: ids to delete, or everything.
const Deletion = Schema.Struct({
  delete: Schema.optional(Schema.Array(Schema.String)),
  clear: Schema.optional(Schema.Boolean)
})

const InterruptBody = Schema.Struct({ prompt_id: Schema.optional(Schema.String) })

// ComfyUI checks `prompt` and `prompt_id` itself, after numbering the body.
const PromptBody = Schema.Struct({
  prompt: Schema.optional(Schema.Unknown),
  prompt_id: Schema.optional(Schema.Unknown),
  client_id: Schema.optional(Schema.String),
  front: Schema.optional(Schema.Boolean),
  workflow_metadata: Schema.optional(Schema.Unknown),
  extra_data: Schema.optional(Schema.Unknown)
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

// A prompt id as ComfyUI's `validate_job_id` takes one from a client: a UUID
// in canonical form, lowercase and hyphenated, of any version or variant.
const isJobId = Schema.is(Schema.String.check(Schema.isGUID(), Schema.isLowercased()))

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
    /** Lets prompts with a `Waits` node run. */
    readonly release: Effect.Effect<void>
    /** Closes every WebSocket from the server side. */
    readonly dropSockets: Effect.Effect<void>
  }
>()("effect-comfy/testing/FakeComfy/Fake") {}

type History = ReadonlyArray<readonly [promptId: string, entry: unknown]>

// The queue and the history in one value, so a prompt moves from one to the
// next in one step, as in ComfyUI, and is never in neither.
interface Prompts {
  readonly running: ReadonlyArray<Job>
  readonly pending: ReadonlyArray<Job>
  /** In the order prompts first finished, as ComfyUI's dict keeps it. */
  readonly history: History
}

// As a Python dict does, an id already in the history keeps its place.
const addToHistory = (history: History, promptId: string, entry: unknown): History =>
  Array.some(history, ([id]) => id === promptId)
    ? Array.map(history, (kept) => (kept[0] === promptId ? ([promptId, entry] as const) : kept))
    : Array.append(history, [promptId, entry] as const)

const remainingIn = ({ pending, running }: Prompts) => running.length + pending.length

// As ComfyUI's `delete_queue_item` does for each id it is sent: one pending
// prompt with the id goes, if there is one, though a client may have queued
// it twice. ComfyUI takes the first it finds in its heap; the fake keeps no
// heap, and takes the one queued first.
const deleteFirst = (pending: ReadonlyArray<Job>, promptId: string): ReadonlyArray<Job> =>
  Option.match(
    Array.findFirstIndex(pending, (job) => job.promptId === promptId),
    {
      onNone: () => pending,
      onSome: (index) => Array.remove(pending, index)
    }
  )

interface Client {
  readonly clientId: string
  readonly writer: Socket.Writer
}

interface State {
  /** A prompt waiting for `release` watches it, to give up once deleted. */
  readonly prompts: SubscriptionRef.SubscriptionRef<Prompts>
  readonly sockets: Ref.Ref<ReadonlyArray<Client>>
  readonly counter: Ref.Ref<number>
  readonly jobs: Queue.Queue<Job>
  /** Ends the running `Busy` prompt as interrupted. */
  readonly interrupt: Ref.Ref<Option.Option<Deferred.Deferred<void>>>
  /** Uploaded images, by `uploadKey`. */
  readonly uploads: Ref.Ref<Readonly<Record<string, Uint8Array>>>
  /** Each prompt that succeeded, as JSON, whose outputs ComfyUI would have cached. */
  readonly succeeded: Ref.Ref<HashSet.HashSet<string>>
}

class FakeState extends Context.Service<FakeState, State>()("effect-comfy/testing/FakeComfy/FakeState") {}

const queueItem = (job: Job) => [job.number, job.promptId, job.prompt, { client_id: job.clientId }, ["9"]]

// Sends a message to the sockets of one client, or to every socket.
const sendTo = Effect.fnUntraced(function* (state: State, clientId: string | undefined, message: string | Uint8Array) {
  const sockets = yield* Ref.get(state.sockets)
  yield* Effect.forEach(
    Array.filter(sockets, (socket) => clientId === undefined || socket.clientId === clientId),
    (socket) => Effect.ignore(socket.writer.write(message)),
    { discard: true }
  )
})

const succeededStatus = { status_str: "success", completed: true }
const failedStatus = { status_str: "error", completed: false }

const FakeLayer = Layer.effectContext(
  Effect.gen(function* () {
    const state: State = {
      prompts: yield* SubscriptionRef.make<Prompts>({ running: [], pending: [], history: [] }),
      sockets: yield* Ref.make<ReadonlyArray<Client>>([]),
      counter: yield* Ref.make(0),
      jobs: yield* Queue.unbounded<Job>(),
      interrupt: yield* Ref.make(Option.none<Deferred.Deferred<void>>()),
      uploads: yield* Ref.make<Readonly<Record<string, Uint8Array>>>({}),
      succeeded: yield* Ref.make(HashSet.empty<string>())
    }
    const released = yield* Latch.make(false)

    const broadcastStatus = Effect.flatMap(SubscriptionRef.get(state.prompts), (prompts) =>
      sendTo(state, undefined, statusFrame(remainingIn(prompts)))
    )

    // Whether the running prompt runs until something interrupts it (true),
    // or until the test releases it (false).
    const busy = Effect.gen(function* () {
      const stop = yield* Deferred.make<void>()
      yield* Ref.set(state.interrupt, Option.some(stop))
      const stopped = yield* Effect.raceFirst(Effect.as(Deferred.await(stop), true), Effect.as(released.await, false))
      yield* Ref.set(state.interrupt, Option.none())
      return stopped
    })

    const isPending = (prompts: Prompts, job: Job) => Array.some(prompts.pending, (j) => j.number === job.number)

    // Ends once the job is no longer pending: deleted from the queue.
    const leavesQueue = (job: Job) =>
      SubscriptionRef.changes(state.prompts).pipe(
        Stream.filter((prompts) => !isPending(prompts, job)),
        Stream.take(1),
        Stream.runDrain
      )

    // ComfyUI's prompt worker (main.py `prompt_worker`), one prompt at a time.
    const runJob = Effect.fnUntraced(function* (job: Job) {
      // A `Waits` prompt deleted from the queue stops holding up the ones
      // behind it at once: in ComfyUI it is gone from the queue.
      if (picks(job.scenarios, "Waits")) {
        yield* Effect.raceFirst(released.await, leavesQueue(job))
      }
      // A prompt deleted from the queue while it waited does not run.
      const starts = yield* SubscriptionRef.modify(state.prompts, (prompts) =>
        isPending(prompts, job)
          ? [
              true,
              {
                ...prompts,
                pending: Array.filter(prompts.pending, (j) => j.number !== job.number),
                running: [job]
              }
            ]
          : [false, prompts]
      )
      if (!starts) {
        return
      }
      const { promptId } = job
      const timestamp = 1_764_000_000_000
      // As ComfyUI's `send_sync` does while the prompt runs, every message
      // carries the prompt's workflow metadata; the history keeps the data
      // without it.
      const send = (type: string, data: Record<string, unknown>) =>
        sendTo(state, job.clientId, frame(type, { ...job.workflow, ...data }))
      const messages = yield* Ref.make<ReadonlyArray<readonly [string, unknown]>>([])
      const record = (type: string, data: Record<string, unknown>) =>
        Effect.andThen(
          Ref.update(messages, (all) => [...all, [type, data] as const]),
          send(type, data)
        )
      const nodeState = (value: number, max: number) =>
        send("progress_state", { prompt_id: promptId, nodes: { "3": { value, max, state: "running" } } })
      const output = { images: [outputImage] }

      // `task_done` writes the history and updates the queue, then the
      // worker tells the client the prompt is over.
      const finish = Effect.fnUntraced(function* (
        outputs: Record<string, unknown>,
        status: { readonly status_str: string; readonly completed: boolean }
      ) {
        const sent = yield* Ref.get(messages)
        yield* SubscriptionRef.update(state.prompts, (prompts) => ({
          ...prompts,
          running: [],
          history: addToHistory(prompts.history, promptId, {
            prompt: queueItem(job),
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
        yield* send("progress_state", { prompt_id: promptId, nodes: { "9": { value: 1, max: 1, state: "finished" } } })
        yield* record("execution_success", { prompt_id: promptId, timestamp })
        yield* finish({ "9": output }, succeededStatus)
        return
      }
      yield* record("execution_cached", { nodes: ["4"], prompt_id: promptId, timestamp })
      yield* send("executing", { node: "3", display_node: "3", prompt_id: promptId })
      yield* nodeState(0, 1)

      if (picks(job.scenarios, "Fails")) {
        yield* record("execution_error", {
          prompt_id: promptId,
          node_id: "3",
          node_type: "KSampler",
          executed: ["4"],
          exception_message: "CUDA out of memory",
          exception_type: "torch.OutOfMemoryError",
          traceback: ["  File ...\n"],
          current_inputs: {},
          current_outputs: {},
          timestamp
        })
        yield* finish({}, failedStatus)
        return
      }
      yield* send("progress", { value: 1, max: 2, prompt_id: promptId, node: "3" })
      yield* nodeState(1, 2)

      if (picks(job.scenarios, "Interrupted") || (picks(job.scenarios, "Busy") && (yield* busy))) {
        yield* record("execution_interrupted", {
          prompt_id: promptId,
          node_id: "3",
          node_type: "KSampler",
          executed: ["4"],
          timestamp
        })
        yield* finish({}, failedStatus)
        return
      }
      yield* sendTo(state, job.clientId, previewFrame(promptId, "3", job.workflow))
      yield* send("progress", { value: 2, max: 2, prompt_id: promptId, node: "3" })
      yield* send("executing", { node: "9", display_node: "9", prompt_id: promptId })
      yield* send("executed", { node: "9", display_node: "9", output, prompt_id: promptId })
      yield* record("execution_success", { prompt_id: promptId, timestamp })
      yield* Ref.update(state.succeeded, HashSet.add(key))
      yield* finish({ "9": output }, succeededStatus)
    })

    yield* Effect.forkScoped(Effect.forever(Effect.flatMap(Queue.take(state.jobs), (job) => runJob(job))))

    const fake = Fake.of({
      posts: yield* Ref.make<ReadonlyArray<{ readonly path: string; readonly body: unknown }>>([]),
      hellos: yield* Queue.unbounded<string>(),
      classRequests: yield* Ref.make<ReadonlyArray<string>>([]),
      files: yield* Ref.make(Record.mapKeys(savedWorkflows, (path) => `workflows/${path}`)),
      users: yield* Ref.make<ReadonlyArray<string>>([]),
      upload: yield* Ref.make(""),
      release: released.open,
      dropSockets: Effect.gen(function* () {
        const sockets = yield* Ref.getAndSet(state.sockets, [])
        yield* Effect.forEach(sockets, (socket) => Effect.ignore(socket.writer.write(new Socket.CloseEvent(1001))), {
          discard: true
        })
      })
    })
    return Context.make(Fake, fake).pipe(Context.add(FakeState, state))
  })
)

const json = (body: unknown, status = 200) => HttpServerResponse.jsonUnsafe(body, { status })

// Prompt ids are UUIDs, never integer-like, so an object keeps their order.
const historyJson = (entries: History) => json(Record.fromEntries(entries))

// ComfyUI answers a missing thing, and what only changes its state, with no body.
const empty = (status = 200) => HttpServerResponse.empty({ status })

// The request's body, as JSON.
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

// Notes the `comfy-user` header of a user data request.
const recordUser = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const fake = yield* Fake
  yield* Ref.update(fake.users, (all) => [...all, request.headers["comfy-user"] ?? ""])
})

// `GET /v2/userdata?path=workflows`: every file and folder under it, each
// once, with paths relative to the user's folder.
const listing = (files: Readonly<Record<string, unknown>>) =>
  Array.dedupeWith(
    Array.flatMap(
      Array.filter(Record.keys(files), (path) => String.startsWith("workflows/")(path)),
      (path: string) => {
        const [folders, name] = Array.unappend(String.split(path, "/"))
        return [
          // Each folder by its path from the user's folder: `workflows/a/b`.
          ...Array.map(Array.drop(folders, 1), (folder, i) => ({
            name: folder,
            path: Array.join(Array.take(folders, i + 2), "/"),
            type: "directory"
          })),
          { name, path, type: "file", size: 100, modified: savedAt }
        ]
      }
    ),
    (a: { readonly path: string }, b: { readonly path: string }) => a.path === b.path
  )

// A file's details, as `full_info=true` asks for, `modified` in milliseconds.
const fileInfo = (path: string) => ({ path, size: 100, modified: savedAt * 1000, created: savedAt * 1000 })

const unquote = Option.liftThrowable((text: string) => decodeURIComponent(text))

// A user data path parameter, which the client sends as one encoded segment.
// ComfyUI's `user_manager.py` decodes a path with a `%` in it once more.
const userPath = (name: "file" | "dest") =>
  Effect.map(HttpRouter.params, (params) => {
    const raw = Option.getOrElse(
      Option.flatMap(Record.get(params, name), (value) => Option.fromUndefinedOr(value)),
      () => ""
    )
    const once = Option.getOrElse(unquote(raw), () => raw)
    return String.includes("%")(once) ? Option.getOrElse(unquote(once), () => once) : once
  })

// A path that climbs out of the user's folder, which ComfyUI forbids.
const escapes = (path: string) =>
  String.startsWith("/")(path) || Array.some(String.split(path, "/"), (part) => part === "..")

const forbidden = empty(403)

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

// The whitespace Python's `int()` strips: JavaScript's `\s` without U+FEFF,
// and with U+0085. (`str.isspace` takes U+001C to U+001F too, but `int()`
// strips only ASCII's six and Unicode's other spaces.)
const pythonSpace = "[\\t-\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]*"

const isDecimal = (char: string) => /^\p{Nd}$/u.test(char)

// Unicode encodes each script's decimal digits as a run of ten, 0 to 9, some
// runs right after others, so a digit's value is its distance, mod 10, from
// the first digit of the unbroken stretch it is in.
const digitValue = (codePoint: number, start = codePoint): number =>
  isDecimal(globalThis.String.fromCodePoint(start - 1)) ? digitValue(codePoint, start - 1) : (codePoint - start) % 10

const digitsOf = (text: string): ReadonlyArray<number> =>
  Array.getSomes(
    Array.map(Array.fromIterable(text), (char) =>
      Option.map(
        Option.filter(String.codePointAt(char, 0), () => isDecimal(char)),
        (codePoint) => digitValue(codePoint)
      )
    )
  )

// An integer as Python's `int()` reads it: decimal digits of any script,
// with single underscores between them and an optional sign, padded with
// Python's whitespace. Python converts at most 4300 digits
// (`sys.get_int_max_str_digits()`) and raises past that. A value past the
// largest safe integer reads as that integer, which is just as far past the
// history's length.
const decodePythonInt = Schema.decodeUnknownOption(
  Schema.String.check(
    Schema.isPattern(new RegExp(`^${pythonSpace}[+-]?\\p{Nd}+(?:_\\p{Nd}+)*${pythonSpace}$`, "u")),
    Schema.makeFilter((text: string) => digitsOf(text).length <= 4300 || "at most 4300 digits")
  ).pipe(
    Schema.decodeTo(Schema.Int, {
      decode: SchemaGetter.transform((text: string) => {
        const magnitude = Array.reduce(digitsOf(text), 0, (total, digit) =>
          Math.min(total * 10 + digit, Number.MAX_SAFE_INTEGER)
        )
        return String.includes("-")(text) ? -magnitude : magnitude
      }),
      encode: SchemaGetter.forbidden(() => "only query parameters are read as Python's int()")
    })
  )
)

// ComfyUI overwrites unless told `overwrite=false`.
const overwrites = Effect.map(queryParam("overwrite"), (value) => !Option.contains(value, "false"))

// A query parameter ComfyUI reads with `int()`: none when it is absent, and a
// failure for text `int()` raises on.
const intParam = (name: string) =>
  Effect.flatMap(queryParam(name), (value) =>
    Option.match(value, {
      onNone: () => Effect.succeedNone,
      onSome: (text) => Effect.asSome(Effect.fromOption(decodePythonInt(text)))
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

// The folders `GET /view` and the uploads read from.
const folderTypes: ReadonlyArray<string> = ["output", "input", "temp"]

const uploadKey = (type: string, subfolder: string, name: string) => `${type}/${subfolder}/${name}`

// As ComfyUI's `image_upload` names a file it is not told to overwrite: the
// name it was sent, or `name (1).png` and so on past the files already there,
// stopping at a file with the same bytes, which it keeps.
const uploadName = (
  stored: Readonly<Record<string, Uint8Array>>,
  type: string,
  subfolder: string,
  filename: string,
  content: Uint8Array
): string => {
  const dot = String.lastIndexOf(".")(filename)
  const [base, extension] = Option.match(dot, {
    onNone: () => [filename, ""] as const,
    onSome: (at) => [String.slice(0, at)(filename), String.slice(at)(filename)] as const
  })
  const candidates = [filename, ...Array.makeBy(Record.size(stored) + 1, (i) => `${base} (${i + 1})${extension}`)]
  return Option.getOrElse(
    Array.findFirst(candidates, (name) =>
      Option.match(Record.get(stored, uploadKey(type, subfolder, name)), {
        onNone: () => true,
        onSome: (existing) => Bytes.Equivalence(existing, content)
      })
    ),
    () => filename
  )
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

const Routes = Layer.mergeAll(
  HttpRouter.add("GET", "/system_stats", json(systemStats)),
  HttpRouter.add("GET", "/object_info", json(objectInfo)),
  HttpRouter.add(
    "GET",
    "/object_info/:nodeClass",
    Effect.gen(function* () {
      const { nodeClass = "" } = yield* HttpRouter.params
      const fake = yield* Fake
      yield* Ref.update(fake.classRequests, (all) => [...all, nodeClass])
      // ComfyUI answers a class it does not have with an empty object.
      return json(
        Option.match(Record.get(objectInfo, nodeClass), {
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
  HttpRouter.add("GET", "/models", json(["checkpoints", "loras", "vae"])),
  HttpRouter.add(
    "GET",
    "/models/:folder",
    Effect.map(HttpRouter.params, ({ folder }) =>
      folder === "checkpoints" ? json(["sd_xl_base_1.0.safetensors", "v1-5-pruned.safetensors"]) : empty(404)
    )
  ),
  HttpRouter.add("GET", "/embeddings", json(["easynegative"])),
  HttpRouter.add(
    "GET",
    "/v2/userdata",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* queryParam("path")
      const files = yield* Ref.get((yield* Fake).files)
      const found = Option.contains(path, "workflows") ? listing(files) : []
      return Array.isReadonlyArrayNonEmpty(found)
        ? json(found)
        : HttpServerResponse.text("Requested path not found", { status: 404 })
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
      const files = yield* Ref.get((yield* Fake).files)
      const prefix = `${dir}/`
      const under = Array.filterMap(Record.keys(files), (path) =>
        String.startsWith(prefix)(path) ? Result.succeed(String.slice(prefix.length)(path)) : Result.failVoid
      )
      const listed = (yield* flag("recurse")) ? under : Array.filter(under, (path) => !String.includes("/")(path))
      if (!Array.isReadonlyArrayNonEmpty(under)) {
        return empty(404)
      }
      return (yield* flag("full_info"))
        ? json(Array.map(listed, (path) => fileInfo(path)))
        : (yield* flag("split"))
          ? json(Array.map(listed, (path) => [path, ...String.split(path, "/")]))
          : json(listed)
    })
  ),
  HttpRouter.add(
    "GET",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userPath("file")
      if (escapes(path)) {
        return forbidden
      }
      const files = yield* Ref.get((yield* Fake).files)
      return Option.match(Record.get(files, path), { onNone: () => empty(404), onSome: (file) => json(file) })
    })
  ),
  HttpRouter.add(
    "POST",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userPath("file")
      if (escapes(path)) {
        return forbidden
      }
      const { files } = yield* Fake
      if (!(yield* overwrites) && Record.has(yield* Ref.get(files), path)) {
        return conflict
      }
      const body = yield* Effect.orDie(requestJson)
      yield* Ref.update(files, Record.set(path, body))
      return json((yield* fullInfo) ? fileInfo(path) : path)
    })
  ),
  HttpRouter.add(
    "POST",
    "/userdata/:file/move/:dest",
    Effect.gen(function* () {
      yield* recordUser
      const from = yield* userPath("file")
      const to = yield* userPath("dest")
      if (escapes(from) || escapes(to)) {
        return forbidden
      }
      const { files } = yield* Fake
      const current = yield* Ref.get(files)
      if (!Record.has(current, from)) {
        return empty(404)
      }
      if (!(yield* overwrites) && Record.has(current, to)) {
        return conflict
      }
      yield* Ref.set(files, Record.set(Record.remove(current, from), to, current[from]))
      return json((yield* fullInfo) ? fileInfo(to) : to)
    })
  ),
  HttpRouter.add(
    "DELETE",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userPath("file")
      if (escapes(path)) {
        return forbidden
      }
      const { files } = yield* Fake
      if (!Record.has(yield* Ref.get(files), path)) {
        return empty(404)
      }
      yield* Ref.update(files, Record.remove(path))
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
      // ComfyUI numbers a body first, so one it refuses uses up a number too.
      const count = yield* Ref.getAndUpdate(state.counter, (n) => n + 1)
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
      const job: Job = {
        number: body.front === true ? -count : count,
        promptId: isJobId(body.prompt_id) ? body.prompt_id : yield* randomUuid,
        clientId: body.client_id,
        prompt: body.prompt,
        scenarios: picked,
        workflow: workflowMetadata(body)
      }
      const remaining = remainingIn(
        yield* SubscriptionRef.updateAndGet(state.prompts, (prompts) => ({
          ...prompts,
          pending: [...prompts.pending, job]
        }))
      )
      yield* Queue.offer(state.jobs, job)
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
        // ComfyUI returns its heap, which is not the order prompts run in.
        queue_pending: Array.reverse(Array.map(pending, (prompt) => queueItem(prompt)))
      })
    })
  ),
  HttpRouter.add(
    "POST",
    "/queue",
    Effect.gen(function* () {
      const state = yield* FakeState
      const body = yield* recordPost("/queue", Deletion)
      // As ComfyUI does: only pending prompts go, and unknown ids are skipped.
      const remaining = remainingIn(
        yield* SubscriptionRef.updateAndGet(state.prompts, (prompts) => ({
          ...prompts,
          pending:
            body.clear === true
              ? []
              : Array.reduce(body.delete ?? [], prompts.pending, (rest, promptId) => deleteFirst(rest, promptId))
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
      const state = yield* FakeState
      const body = yield* recordPost("/interrupt", InterruptBody)
      const { running } = yield* SubscriptionRef.get(state.prompts)
      // As ComfyUI does: a prompt id that is not running interrupts nothing.
      const targeted = body.prompt_id === undefined || Array.some(running, (job) => job.promptId === body.prompt_id)
      const stop = yield* Ref.get(state.interrupt)
      if (targeted && Option.isSome(stop)) {
        yield* Deferred.succeed(stop.value, undefined)
      }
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
        onFailure: () =>
          HttpServerResponse.text("500 Internal Server Error\n\nServer got itself in trouble", { status: 500 }),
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
    "/view",
    Effect.gen(function* () {
      const state = yield* FakeState
      const requested = yield* queryParam("filename")
      // ComfyUI answers a request that names no file with a 404, and an empty name with a 400.
      if (Option.isNone(requested)) {
        return empty(404)
      }
      const filename = requested.value
      const type = Option.getOrElse(yield* queryParam("type"), () => "output")
      const subfolder = Option.getOrElse(yield* queryParam("subfolder"), () => "")
      // As ComfyUI does: a name that climbs out of its folder, or a folder it
      // does not have, is a bad request.
      if (
        filename === "" ||
        String.startsWith("/")(filename) ||
        String.includes("..")(filename) ||
        !Array.contains(folderTypes, type)
      ) {
        return empty(400)
      }
      if (filename === outputImage.filename && type === "output") {
        return HttpServerResponse.uint8Array(imageBytes, { contentType: "image/png" })
      }
      return Option.match(Record.get(yield* Ref.get(state.uploads), uploadKey(type, subfolder, filename)), {
        onNone: () => empty(404),
        onSome: (bytes) => HttpServerResponse.uint8Array(bytes, { contentType: "image/png" })
      })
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
        Option.getOrElse(
          Array.findFirst(parts, ({ part }) =>
            Multipart.isField(part) && part.key === name ? Option.some(part.value) : Option.none()
          ),
          () => ""
        )
      const file = Array.findFirst(parts, ({ part, content }) =>
        Multipart.isFile(part) ? Option.some({ name: part.name, content }) : Option.none()
      )
      const filename = Option.match(file, { onNone: () => "image.png", onSome: ({ name }) => name })
      const content = Option.match(file, { onNone: () => new Uint8Array(), onSome: (found) => found.content })
      const type = field("type") || "input"
      const subfolder = field("subfolder")
      const overwrite = field("overwrite") === "true" || field("overwrite") === "1"
      const name = yield* Ref.modify(state.uploads, (stored) => {
        const kept = overwrite ? filename : uploadName(stored, type, subfolder, filename, content)
        return [kept, Record.set(stored, uploadKey(type, subfolder, kept), content)] as const
      })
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
      // ComfyUI closes an earlier socket with the same client id, then greets the new one.
      yield* Ref.update(state.sockets, (sockets) => [
        ...Array.filter(sockets, (s) => s.clientId !== clientId),
        { clientId, writer }
      ])
      const remaining = remainingIn(yield* SubscriptionRef.get(state.prompts))
      yield* writer.write(statusFrame(remaining, clientId))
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

/** A `ComfyConnection` to the fake. */
const Connection = Layer.unwrap(Effect.map(baseUrl, (url) => ComfyConnection.layer({ baseUrl: url })))

/**
 * The fake ComfyUI and the host, served by the `HttpServer` the caller
 * provides, plus a `ComfyConnection` to the fake. The server must listen on
 * TCP at 127.0.0.1.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = HttpRouter.serve(Layer.mergeAll(Routes, ComfyHost.layer({ token })), {
  disableListenLog: true,
  disableLogger: true
}).pipe(
  Layer.provideMerge(Connection),
  Layer.provideMerge(FakeLayer),
  Layer.provideMerge(FaultyHttpClient),
  Layer.provide(Socket.layerWebSocketConstructorGlobal)
)

/**
 * The host's RPC WebSocket URL.
 *
 * @since 0.0.0
 * @category accessors
 */
export const hostUrl = Effect.map(baseUrl, (url) => `ws://${url.host}/rpc`)
