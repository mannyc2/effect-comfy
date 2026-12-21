/**
 * Implements `ComfyRpcs` against a ComfyUI server: REST for the one-shot
 * procedures, the WebSocket for `Run`, `WatchPrompt`, `QueueStatus`,
 * `Events` and `SubscribeLogs`.
 *
 * The layer needs a `ComfyConnection`. Provide it to `RpcServer` to host the
 * operations; `ComfyClient.layerFromConnection` uses it to call them
 * in-process. When a `Reactivity` service is present in the environment, write
 * handlers invalidate the matching `ComfyRpcs.ReactivityKeys`.
 *
 * Queueing is safe to retry: a workflow sent with a prompt id (the caller's,
 * or a fresh UUID) is queued once, even when the answer to `POST /prompt` is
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
 * @since 0.0.0
 */
import { Effect, Layer } from "effect"
import { Reactivity } from "effect/reactivity"
import type { Rpc, RpcGroup } from "effect/rpc"
import { ComfyConnection } from "./ComfyConnection.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import * as Files from "./internal/files.ts"
import * as ComfyHttp from "./internal/http.ts"
import * as Logs from "./internal/logs.ts"
import { makeProcedures } from "./internal/operations.ts"
import * as Prompts from "./internal/prompts.ts"
import * as Templates from "./internal/templates.ts"

const handlers = ComfyRpcs.toLayer(
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const http = yield* ComfyHttp.ComfyHttp
    const prompts = yield* Prompts.Prompts
    const files = yield* Files.Files
    const templates = yield* Templates.Templates
    const logs = yield* Logs.Logs
    const reactivity = yield* Effect.serviceOption(Reactivity.Reactivity)

    return ComfyRpcs.of(makeProcedures({ connection, http, prompts, files, templates, logs }, reactivity))
  })
)

// The services the handlers are written with, all over one connection.
const services = Templates.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(Prompts.layer, Files.layer, Logs.layer)),
  Layer.provideMerge(ComfyHttp.layer)
)

/**
 * @since 0.0.0
 * @category layers
 */
export const layer: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof ComfyRpcs>>, never, ComfyConnection> = handlers.pipe(
  Layer.provide(services)
)
