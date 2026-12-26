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
 * `layerClient` leave it, the nodes its outputs need run, each after those it
 * reads; a sampler (`KSampler`, `SamplerCustom` and those named like them)
 * takes two steps, with a preview at the second; and each output node that
 * takes an image gives `outputImage`, the same one at every node, whatever its
 * `filename_prefix`. A workflow with no output node, which ComfyUI refuses,
 * runs whole and gives the image at a node `"9"`. For files named as ComfyUI
 * names them, and a workflow checked as ComfyUI checks it, take
 * `DryRun.layer`. These class types change what the prompt does:
 *
 * - `Fails`: that node raises, as one out of memory (`execution_error`).
 * - `Interrupted`: the prompt is interrupted at that node, after its first
 *   step (`execution_interrupted`).
 * - `Waits`: the prompt, and those due to run after it, stay queued until the
 *   test calls `release`, or until the prompt is deleted from the queue. One
 *   due to run before it, such as a `front` one, still runs.
 * - `Busy`: that node takes its first step, then works until the test calls
 *   `release` (and the prompt goes on) or ComfyUI is asked to interrupt the
 *   prompt, at any time after it started.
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
import { Effect, Layer } from "effect"
import { HttpRouter, type HttpServer } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import * as ComfyClient from "../ComfyClient.ts"
import type * as ComfyConnection from "../ComfyConnection.ts"
import * as ComfyHost from "../ComfyHost.ts"
import { Connection, MemoryConnection, baseUrl } from "./internal/connection.ts"
import { type Fake, type Options } from "./internal/fake.ts"
import { fakeLayer } from "./internal/fakeLayer.ts"
import { token } from "./internal/fixtures.ts"
import { Routes } from "./internal/routes.ts"

export { Fake, type Options, type Post, type Prompt } from "./internal/fake.ts"

export {
  gallery,
  imageBytes,
  modelMetadata,
  nodeReplacements,
  outputImage,
  previewBytes,
  savedAt,
  savedSettings,
  savedWorkflows,
  serverFeatures,
  systemStats,
  token
} from "./internal/fixtures.ts"

export { Outcome, StoredFile } from "./internal/outcome.ts"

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
