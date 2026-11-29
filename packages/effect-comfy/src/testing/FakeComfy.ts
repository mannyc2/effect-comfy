/**
 * A fake ComfyUI on a real HTTP server, for tests.
 *
 * It answers the REST endpoints the handlers use and runs queued prompts one
 * at a time, sending the WebSocket messages ComfyUI sends, in ComfyUI's order
 * and shapes (checked against ComfyUI 892d255: `server.py`, `execution.py`,
 * `main.py`, `comfy_execution/progress.py`). A prompt's events go only to the
 * socket whose client id queued it; `status` goes to every socket.
 *
 * What a prompt does depends on the class types in its workflow:
 *
 * - `Fails`: a node raises (`execution_error`).
 * - `Interrupted`: the prompt is interrupted (`execution_interrupted`).
 * - `Waits`: the prompt stays queued until the test calls `release`.
 * - `Busy`: the prompt starts, then runs until the test calls `release`
 *   (and succeeds) or ComfyUI is asked to interrupt it.
 * - `BadNode`: `POST /prompt` rejects the workflow with a 400.
 * - anything else: the prompt succeeds.
 *
 * `POST /interrupt` interrupts the running prompt (only the one named, when
 * the body names one, as ComfyUI does), and `POST /queue` deletes pending
 * prompts or clears them all, so they never run.
 *
 * It also keeps the user's saved workflows (starting with `savedWorkflows`),
 * which the user data routes read and write as ComfyUI's do, and serves a
 * template gallery (`gallery`).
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
  Context,
  Deferred,
  Effect,
  Latch,
  Layer,
  Option,
  Predicate,
  Queue,
  Redacted,
  Record,
  Ref,
  Schema,
  String
} from "effect"
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientError,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse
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
const previewFrame = (promptId: string, node: string): Uint8Array => {
  const metadata = new TextEncoder().encode(
    toJson({
      node_id: node,
      prompt_id: promptId,
      display_node_id: node,
      parent_node_id: null,
      real_node_id: node,
      image_type: "image/jpeg"
    })
  )
  const bytes = new Uint8Array(8 + metadata.length + previewBytes.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 4)
  view.setUint32(4, metadata.length)
  bytes.set(metadata, 8)
  bytes.set(previewBytes, 8 + metadata.length)
  return bytes
}

interface Job {
  readonly number: number
  readonly promptId: string
  readonly clientId: string | undefined
  readonly prompt: unknown
  readonly text: string
}

const AnyJson = Schema.fromJsonString(Schema.Unknown)

// A `POST /queue` or `POST /history` body: ids to delete, or everything.
const Deletion = Schema.Struct({
  delete: Schema.optional(Schema.Array(Schema.String)),
  clear: Schema.optional(Schema.Boolean)
})

const InterruptBody = Schema.Struct({ prompt_id: Schema.optional(Schema.String) })

const PromptBody = Schema.fromJsonString(
  Schema.Struct({
    prompt: Schema.Unknown,
    prompt_id: Schema.optional(Schema.String),
    client_id: Schema.optional(Schema.String),
    front: Schema.optional(Schema.Boolean)
  })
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

// The queue and the history in one value, so a prompt moves from one to the
// next in one step, as in ComfyUI, and is never in neither.
interface Prompts {
  readonly running: ReadonlyArray<Job>
  readonly pending: ReadonlyArray<Job>
  readonly history: Record<string, unknown>
}

const remainingIn = ({ pending, running }: Prompts) => running.length + pending.length

interface State {
  readonly prompts: Ref.Ref<Prompts>
  readonly sockets: Ref.Ref<ReadonlyArray<{ readonly clientId: string; readonly writer: Socket.Writer }>>
  readonly counter: Ref.Ref<number>
  readonly jobs: Queue.Queue<Job>
  /** Ends the running `Busy` prompt as interrupted. */
  readonly interrupt: Ref.Ref<Option.Option<Deferred.Deferred<void>>>
}

class FakeState extends Context.Service<FakeState, State>()("effect-comfy/testing/FakeComfy/FakeState") {}

const queueItem = (job: Job) => [job.number, job.promptId, job.prompt, { client_id: job.clientId }, ["9"]]

const FakeLayer = Layer.effectContext(
  Effect.gen(function* () {
    const state: State = {
      prompts: yield* Ref.make<Prompts>({ running: [], pending: [], history: {} }),
      sockets: yield* Ref.make<ReadonlyArray<{ readonly clientId: string; readonly writer: Socket.Writer }>>([]),
      counter: yield* Ref.make(0),
      jobs: yield* Queue.unbounded<Job>(),
      interrupt: yield* Ref.make(Option.none<Deferred.Deferred<void>>())
    }
    const released = yield* Latch.make(false)

    const sendTo = (clientId: string | undefined, message: string | Uint8Array) =>
      Effect.gen(function* () {
        const sockets = yield* Ref.get(state.sockets)
        yield* Effect.forEach(
          Array.filter(sockets, (socket) => clientId === undefined || socket.clientId === clientId),
          (socket) => Effect.ignore(socket.writer.write(message)),
          { discard: true }
        )
      })

    const queueRemaining = Effect.map(Ref.get(state.prompts), (prompts) => remainingIn(prompts))
    const broadcastStatus = Effect.flatMap(queueRemaining, (n) => sendTo(undefined, statusFrame(n)))

    // ComfyUI's prompt worker (main.py `prompt_worker`), one prompt at a time.
    const runJob = (job: Job) =>
      Effect.gen(function* () {
        if (String.includes("Waits")(job.text)) {
          yield* released.await
        }
        // A prompt deleted from the queue while it waited does not run.
        const starts = yield* Ref.modify(state.prompts, (prompts) =>
          Array.some(prompts.pending, (j) => j.promptId === job.promptId)
            ? [
                true,
                {
                  ...prompts,
                  pending: Array.filter(prompts.pending, (j) => j.promptId !== job.promptId),
                  running: [job]
                }
              ]
            : [false, prompts]
        )
        if (!starts) {
          return
        }
        const send = (message: string | Uint8Array) => sendTo(job.clientId, message)
        const promptId = job.promptId
        const timestamp = 1_764_000_000_000
        const messages: Array<[string, unknown]> = []
        const record = (type: string, data: Record<string, unknown>) =>
          Effect.sync(() => messages.push([type, data])).pipe(Effect.andThen(send(frame(type, data))))

        yield* record("execution_start", { prompt_id: promptId, timestamp })
        yield* record("execution_cached", { nodes: ["4"], prompt_id: promptId, timestamp })
        yield* send(frame("executing", { node: "3", display_node: "3", prompt_id: promptId }))

        // Whether the prompt runs until something interrupts it, then is interrupted.
        const busy = Effect.gen(function* () {
          const stop = yield* Deferred.make<void>()
          yield* Ref.set(state.interrupt, Option.some(stop))
          const stopped = yield* Effect.raceFirst(
            Effect.as(Deferred.await(stop), true),
            Effect.as(released.await, false)
          )
          yield* Ref.set(state.interrupt, Option.none())
          return stopped
        })
        const interrupted =
          String.includes("Interrupted")(job.text) || (String.includes("Busy")(job.text) && (yield* busy))

        let status: { status_str: string; completed: boolean }
        let outputs: Record<string, unknown> = {}
        if (String.includes("Fails")(job.text)) {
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
          status = { status_str: "error", completed: false }
        } else if (interrupted) {
          yield* record("execution_interrupted", {
            prompt_id: promptId,
            node_id: "3",
            node_type: "KSampler",
            executed: ["4"],
            timestamp
          })
          status = { status_str: "error", completed: false }
        } else {
          yield* send(frame("progress", { value: 1, max: 2, prompt_id: promptId, node: "3" }))
          yield* send(
            frame("progress_state", { prompt_id: promptId, nodes: { "3": { value: 1, max: 2, state: "running" } } })
          )
          yield* send(previewFrame(promptId, "3"))
          yield* send(frame("progress", { value: 2, max: 2, prompt_id: promptId, node: "3" }))
          yield* send(frame("executing", { node: "9", display_node: "9", prompt_id: promptId }))
          const output = { images: [outputImage] }
          yield* send(
            frame("executed", {
              node: "9",
              display_node: "9",
              output,
              prompt_id: promptId,
              // Keys ComfyUI adds per workflow; the client ignores them.
              workflow_metadata: { name: "test" }
            })
          )
          outputs = { "9": output }
          yield* record("execution_success", { prompt_id: promptId, timestamp })
          status = { status_str: "success", completed: true }
        }

        // `task_done` writes the history and updates the queue, then the
        // worker tells the client the prompt is over.
        yield* Ref.update(state.prompts, (prompts) => ({
          ...prompts,
          running: [],
          history: Record.set(prompts.history, promptId, {
            prompt: queueItem(job),
            outputs,
            status: { ...status, messages },
            meta: {}
          })
        }))
        yield* broadcastStatus
        yield* send(frame("executing", { node: null, prompt_id: promptId }))
      })

    yield* Effect.forkScoped(Effect.forever(Effect.flatMap(Queue.take(state.jobs), (job) => runJob(job))))

    const posts = yield* Ref.make<ReadonlyArray<{ readonly path: string; readonly body: unknown }>>([])
    const fake = Fake.of({
      posts,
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

const recordPost = (path: string) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const fake = yield* Fake
    const body = yield* Effect.flatMap(request.text, (text) => Schema.decodeEffect(AnyJson)(text)).pipe(Effect.orDie)
    yield* Ref.update(fake.posts, (all) => [...all, { path, body }])
    return body
  })

// Notes the `comfy-user` header of a user data request.
const recordUser = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const fake = yield* Fake
  yield* Ref.update(fake.users, (all) => [...all, request.headers["comfy-user"] ?? ""])
})

// `GET /v2/userdata?path=workflows`: every file and folder under it, with
// paths relative to the user's folder.
const listing = (files: Readonly<Record<string, unknown>>) =>
  Array.flatMap(
    Array.filter(Record.keys(files), (path) => String.startsWith("workflows/")(path)),
    (path: string) => {
      const [folders, name] = Array.unappend(String.split(path, "/"))
      return [
        ...Array.map(Array.drop(folders, 1), (folder) => ({
          name: folder,
          path: `workflows/${folder}`,
          type: "directory"
        })),
        { name, path, type: "file", size: 100, modified: savedAt }
      ]
    }
  )

// What a write answers with `full_info=true`, `modified` in milliseconds.
const fileInfo = (path: string) => json({ path, size: 100, modified: savedAt * 1000, created: savedAt * 1000 })

// A user data path parameter, which the client sends as one encoded segment.
const userPath = (name: "file" | "dest") =>
  Effect.map(HttpRouter.params, (params) => decodeURIComponent(params[name] ?? ""))

// ComfyUI overwrites unless told `overwrite=false`.
const overwrites = Effect.map(HttpServerRequest.ParsedSearchParams, (params) => params.overwrite !== "false")

const conflict = HttpServerResponse.text("File already exists", { status: 409 })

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
      const definition = objectInfo[nodeClass]
      // ComfyUI answers a class it does not have with an empty object.
      return json(definition === undefined ? {} : { [nodeClass]: definition })
    })
  ),
  HttpRouter.add("GET", "/models", json(["checkpoints", "loras", "vae"])),
  HttpRouter.add(
    "GET",
    "/models/:folder",
    Effect.map(HttpRouter.params, ({ folder }) =>
      folder === "checkpoints" ? json(["sd_xl_base_1.0.safetensors", "v1-5-pruned.safetensors"]) : json({}, 404)
    )
  ),
  HttpRouter.add("GET", "/embeddings", json(["easynegative"])),
  HttpRouter.add(
    "GET",
    "/v2/userdata",
    Effect.gen(function* () {
      yield* recordUser
      const params = yield* HttpServerRequest.ParsedSearchParams
      const files = yield* Ref.get((yield* Fake).files)
      return params.path === "workflows" ? json(listing(files)) : json({ error: "not found" }, 404)
    })
  ),
  HttpRouter.add(
    "GET",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userPath("file")
      const files = yield* Ref.get((yield* Fake).files)
      return Option.match(Record.get(files, path), { onNone: () => json({}, 404), onSome: (file) => json(file) })
    })
  ),
  HttpRouter.add(
    "POST",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userPath("file")
      const request = yield* HttpServerRequest.HttpServerRequest
      const { files } = yield* Fake
      if (!(yield* overwrites) && Record.has(yield* Ref.get(files), path)) {
        return conflict
      }
      const body = yield* Effect.flatMap(request.text, (text) => Schema.decodeEffect(AnyJson)(text)).pipe(Effect.orDie)
      yield* Ref.update(files, Record.set(path, body))
      return fileInfo(path)
    })
  ),
  HttpRouter.add(
    "POST",
    "/userdata/:file/move/:dest",
    Effect.gen(function* () {
      yield* recordUser
      const from = yield* userPath("file")
      const to = yield* userPath("dest")
      const { files } = yield* Fake
      const current = yield* Ref.get(files)
      if (!Record.has(current, from)) {
        return json({}, 404)
      }
      if (!(yield* overwrites) && Record.has(current, to)) {
        return conflict
      }
      yield* Ref.set(files, Record.set(Record.remove(current, from), to, current[from]))
      return fileInfo(to)
    })
  ),
  HttpRouter.add(
    "DELETE",
    "/userdata/:file",
    Effect.gen(function* () {
      yield* recordUser
      const path = yield* userPath("file")
      const { files } = yield* Fake
      if (!Record.has(yield* Ref.get(files), path)) {
        return json({}, 404)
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
      const body = yield* Schema.decodeEffect(PromptBody)(text).pipe(Effect.orDie)
      const posted = yield* Schema.decodeEffect(AnyJson)(text).pipe(Effect.orDie)
      yield* Ref.update(fake.posts, (all) => [...all, { path: "/prompt", body: posted }])
      if (String.includes("BadNode")(text)) {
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
      const count = yield* Ref.getAndUpdate(state.counter, (n) => n + 1)
      const job: Job = {
        number: body.front === true ? -count : count,
        promptId: body.prompt_id ?? "generated-by-server",
        clientId: body.client_id,
        prompt: body.prompt,
        text
      }
      const remaining = remainingIn(
        yield* Ref.updateAndGet(state.prompts, (prompts) => ({ ...prompts, pending: [...prompts.pending, job] }))
      )
      yield* Queue.offer(state.jobs, job)
      const sockets = yield* Ref.get(state.sockets)
      yield* Effect.forEach(sockets, (socket) => Effect.ignore(socket.writer.write(statusFrame(remaining))), {
        discard: true
      })
      return json({ prompt_id: job.promptId, number: job.number, node_errors: {} })
    })
  ),
  HttpRouter.add(
    "GET",
    "/queue",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { pending, running } = yield* Ref.get(state.prompts)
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
      const body = yield* Effect.flatMap(recordPost("/queue"), (posted) =>
        Schema.decodeUnknownEffect(Deletion)(posted)
      ).pipe(Effect.orDie)
      // As ComfyUI does: only pending prompts go, and unknown ids are skipped.
      const remaining = remainingIn(
        yield* Ref.updateAndGet(state.prompts, (prompts) => ({
          ...prompts,
          pending:
            body.clear === true
              ? []
              : Array.filter(prompts.pending, (job) => !Array.contains(body.delete ?? [], job.promptId))
        }))
      )
      const sockets = yield* Ref.get(state.sockets)
      yield* Effect.forEach(sockets, (socket) => Effect.ignore(socket.writer.write(statusFrame(remaining))), {
        discard: true
      })
      return json({})
    })
  ),
  HttpRouter.add(
    "POST",
    "/interrupt",
    Effect.gen(function* () {
      const state = yield* FakeState
      const body = yield* Effect.flatMap(recordPost("/interrupt"), (posted) =>
        Schema.decodeUnknownEffect(InterruptBody)(posted)
      ).pipe(Effect.orDie)
      const { running } = yield* Ref.get(state.prompts)
      // As ComfyUI does: a prompt id that is not running interrupts nothing.
      const targeted = body.prompt_id === undefined || Array.some(running, (job) => job.promptId === body.prompt_id)
      const stop = yield* Ref.get(state.interrupt)
      if (targeted && Option.isSome(stop)) {
        yield* Deferred.succeed(stop.value, undefined)
      }
      return json({})
    })
  ),
  HttpRouter.add("POST", "/free", Effect.as(recordPost("/free"), json({}))),
  HttpRouter.add(
    "POST",
    "/history",
    Effect.gen(function* () {
      const state = yield* FakeState
      const body = yield* Effect.flatMap(recordPost("/history"), (posted) =>
        Schema.decodeUnknownEffect(Deletion)(posted)
      ).pipe(Effect.orDie)
      // As ComfyUI does: ids it does not have are skipped.
      yield* Ref.update(state.prompts, (prompts) => ({
        ...prompts,
        history:
          body.clear === true
            ? {}
            : Array.reduce(body.delete ?? [], prompts.history, (rest, id) => Record.remove(rest, id))
      }))
      return json({})
    })
  ),
  HttpRouter.add(
    "GET",
    "/history",
    Effect.gen(function* () {
      const state = yield* FakeState
      const params = yield* HttpServerRequest.ParsedSearchParams
      const history = Record.toEntries((yield* Ref.get(state.prompts)).history)
      const max = Predicate.isString(params.max_items) ? Number(params.max_items) : history.length
      return json(Record.fromEntries(Array.takeRight(history, max)))
    })
  ),
  HttpRouter.add(
    "GET",
    "/history/:promptId",
    Effect.gen(function* () {
      const state = yield* FakeState
      const { promptId } = yield* HttpRouter.params
      const { history } = yield* Ref.get(state.prompts)
      const entry = promptId === undefined ? Option.none() : Record.get(history, promptId)
      return json(Option.isSome(entry) && promptId !== undefined ? { [promptId]: entry.value } : {})
    })
  ),
  HttpRouter.add(
    "GET",
    "/view",
    Effect.gen(function* () {
      const params = yield* HttpServerRequest.ParsedSearchParams
      return params.filename === outputImage.filename && params.type === "output"
        ? HttpServerResponse.uint8Array(imageBytes, { contentType: "image/png" })
        : json({}, 404)
    })
  ),
  HttpRouter.add(
    "POST",
    "/upload/image",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const fake = yield* Fake
      const text = yield* Effect.orDie(request.text)
      yield* Ref.set(fake.upload, text)
      const field = (name: string) =>
        Option.getOrElse(
          Option.flatMap(Option.fromNullishOr(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(text)), (m) =>
            Option.fromNullishOr(m[1])
          ),
          () => ""
        )
      const filename = Option.getOrElse(
        Option.flatMap(Option.fromNullishOr(/filename="([^"]*)"/.exec(text)), (m) => Option.fromNullishOr(m[1])),
        () => "image.png"
      )
      return json({ name: filename, subfolder: field("subfolder"), type: field("type") || "input" })
    })
  ),
  HttpRouter.add(
    "GET",
    "/ws",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const params = yield* HttpServerRequest.ParsedSearchParams
      const state = yield* FakeState
      const fake = yield* Fake
      const clientId = Predicate.isString(params.clientId) ? params.clientId : "anonymous"
      const socket = yield* Effect.orDie(request.upgrade)
      const writer = yield* socket.writer
      const reader = yield* Effect.orDie(socket.reader)
      // ComfyUI closes an earlier socket with the same client id, then greets the new one.
      yield* Ref.update(state.sockets, (sockets) => [
        ...Array.filter(sockets, (s) => s.clientId !== clientId),
        { clientId, writer }
      ])
      const remaining = remainingIn(yield* Ref.get(state.prompts))
      yield* writer.write(statusFrame(remaining, clientId))
      const first = yield* Effect.option(reader.pull)
      yield* Option.match(
        Option.flatMap(first, (chunk) => Array.head(chunk)),
        {
          onNone: () => Effect.void,
          onSome: (message) => (Predicate.isString(message) ? Queue.offer(fake.hellos, message) : Effect.void)
        }
      )
      yield* Effect.ignore(Effect.forever(reader.pull))
      return HttpServerResponse.empty()
    })
  )
)

// Fails the way a dropped connection does: `DropsRequest` before the prompt
// reaches the server (the first time only), `DropsReply` after it was queued.
const FaultyHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const dropped = yield* Ref.make(false)
    return HttpClient.make((request) =>
      Effect.gen(function* () {
        const body = request.body
        const text = body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(body.body) : ""
        const transportError = new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: "connection reset" })
        })
        if (String.includes("DropsRequest")(text) && !(yield* Ref.getAndSet(dropped, true))) {
          return yield* transportError
        }
        const response = yield* client.execute(request)
        if (String.includes("DropsReply")(text)) {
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
