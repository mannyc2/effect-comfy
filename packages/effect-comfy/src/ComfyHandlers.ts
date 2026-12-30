/**
 * Implements `ComfyRpcs` against a ComfyUI server: REST for the one-shot
 * procedures, the WebSocket for `Run`, `WatchPrompt`, `QueueStatus`,
 * `Events` and `SubscribeLogs`.
 *
 * The layer needs a `ComfyConnection`. Provide it to `RpcServer` to host the
 * operations; `ComfyClient.layerFromConnection` uses it to call them
 * in-process. Writes invalidate the matching `ComfyRpcs.ReactivityKeys` in the
 * connection's `Reactivity`.
 *
 * Queueing is safe to retry: a workflow sent with a prompt id (the caller's,
 * or a fresh UUID) is queued once, even when the answer to `POST /api/prompt` is
 * lost, and a `Run` with the id of a prompt ComfyUI already has follows that
 * prompt (one that was interrupted is queued again). `Run`, `RunTemplate` and
 * `WatchPrompt` end when ComfyUI's history says the prompt finished, also
 * when its events were missed or the socket stays down, and fail with
 * `PromptNotFound` when it left the queue without finishing. They fail with
 * a `ComfyRequestError` once ComfyUI has not answered for the connection's
 * `unreachableAfter`; a `Run` then leaves its prompt on the server when the
 * caller can find it again, as it does when served by a `ComfyHost` whose
 * caller's connection drops. A `Run` cancels only a prompt it queued.
 *
 * Effect's `RpcServer` opens a span for each call, named after the procedure
 * (`Run`), and the handlers add to it what a trace reader needs and nothing
 * of an app's users' data: ids, counts, sizes, flags, node classes and model
 * folders, never a workflow's values, a prompt's text, a file's bytes, a
 * file's or saved workflow's name, or an asset's name, tags, metadata or
 * content hash. A `Run`, `RunTemplate` or `WatchPrompt` adds its prompt id and
 * queue number once `Queued` reports them. Under it, the requests to ComfyUI
 * have Effect's HTTP client spans, which hide the names of `GET /api/view`'s files
 * and what assets are looked for by, and leave out the requests that name a
 * saved workflow or an asset's content hash in their path. A call that fails
 * ends its span with the error, whose message can quote ComfyUI's own, and that
 * can name what was sent (an unknown tag, a missing file). `ComfyTrace` makes
 * spans of a run's nodes.
 *
 * A pool (`ComfyPool`, `MultiHost`) adds the same to the spans of its calls, and
 * which backend did the work, by its id: `comfy.backend`, the last one tried
 * when a call failed over, or `comfy.backends` when several share the work, as
 * in a list merged from all of them.
 *
 * @since 0.0.0
 */
import { Effect, Layer } from "effect"
import type { Rpc, RpcGroup } from "effect/rpc"
import { ComfyConnection } from "./ComfyConnection.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import * as Assets from "./internal/assets.ts"
import { forCallers } from "./internal/checkWorkflow.ts"
import * as Files from "./internal/files.ts"
import * as ComfyHttp from "./internal/http.ts"
import * as Logs from "./internal/logs.ts"
import * as NodeClasses from "./internal/nodeClasses.ts"
import { makeProcedures } from "./internal/operations.ts"
import * as Prompts from "./internal/prompts.ts"
import * as Templates from "./internal/templates.ts"

const handlers = ComfyRpcs.toLayer(
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const http = yield* ComfyHttp.ComfyHttp
    const prompts = yield* Prompts.Prompts
    const files = yield* Files.Files
    const assets = yield* Assets.Assets
    const nodeClasses = yield* NodeClasses.NodeClasses
    const templates = yield* Templates.Templates
    const logs = yield* Logs.Logs

    return ComfyRpcs.of(
      forCallers<never, never>(
        makeProcedures({ connection, http, prompts, files, assets, nodeClasses, templates, logs })
      )
    )
  })
)

// The services the handlers are written with, all over one connection.
const services = Templates.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(Prompts.layer, Files.layer, Assets.layer, NodeClasses.layer, Logs.layer)),
  Layer.provideMerge(ComfyHttp.layer)
)

/**
 * Answers every procedure of `ComfyRpcs` by asking ComfyUI over the
 * `ComfyConnection` it is given.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof ComfyRpcs>>, never, ComfyConnection> = handlers.pipe(
  Layer.provide(services),
  // Fresh, as they hold a connection and what a host keeps from its callers: memoized, they would answer for a second
  // ComfyUI with the first one's, and for a host with a client's.
  Layer.fresh
)
