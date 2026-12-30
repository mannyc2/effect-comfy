/**
 * Builds an isolated per-backend service bundle inside `Layer.fresh(...)` for
 * `ComfyBackends`'s `LayerMap`.
 *
 * `LayerMap.make` shares one `MemoMap` across all keys, so every non-factory
 * layer (`ComfyHttp.layer`, `Prompts.layer`, `Files.layer`, `Assets.layer`,
 * `NodeClasses.layer`, `Logs.layer`, `Templates.layer`) MUST sit inside
 * `Layer.fresh(...)` to prevent backends from collapsing onto the first
 * backend's connection and node classes.
 */
import { Context, Effect, Latch, Layer, Stream } from "effect"
import type { HttpClient } from "effect/http"
import type { Reactivity } from "effect/reactivity"
import type { Socket } from "effect/socket"
import * as ComfyConnection from "../../ComfyConnection.ts"
import type { ComfyRequestError } from "../../ComfyError.ts"
import { ServerEvent } from "../../ComfyEvents.ts"
import * as Assets from "../../internal/assets.ts"
import { checkingWorkflows } from "../../internal/checkWorkflow.ts"
import * as Files from "../../internal/files.ts"
import * as ComfyHttp from "../../internal/http.ts"
import * as Logs from "../../internal/logs.ts"
import * as NodeClasses from "../../internal/nodeClasses.ts"
import { type BackendProcedures, makeProcedures } from "../../internal/operations.ts"
import * as Previews from "../../internal/previews.ts"
import * as Prompts from "../../internal/prompts.ts"
import * as Templates from "../../internal/templates.ts"
import type { BackendId } from "../PoolSchema.ts"
import { withFileOrigins } from "./fileOrigins.ts"

/** What every backend of a pool is built with, and shares. */
export type BackendPlatform = HttpClient.HttpClient | Socket.WebSocketConstructor | Reactivity.Reactivity

/** Direct handle to one isolated ComfyUI backend inside a `ComfyBackends` pool. */
export interface BackendHandle {
  readonly id: BackendId
  readonly connection: ComfyConnection.ComfyConnection["Service"]
  /**
   * Direct in-fiber handlers for every procedure in `ComfyRpcs` on this
   * backend (no inner RPC hop, so caller interruption causes and fiber context
   * propagate straight through). The outputs they answer with name this
   * backend (`ImageRef.backend`).
   */
  readonly procedures: BackendProcedures
}

/** Callbacks pushed by a backend handle into `ComfyBackends`'s live state. */
export interface BackendCallbacks {
  readonly onConnectionState: (state: ComfyConnection.ConnectionState) => Effect.Effect<void>
  readonly onQueueRemaining: (queueRemaining: number) => Effect.Effect<void>
  readonly eagerConnect: boolean
}

/** Internal service key stored in `ComfyBackends`'s `LayerMap`. */
export class BackendEntry extends Context.Service<
  BackendEntry,
  BackendHandle & {
    /**
     * Opens the WebSocket, over which ComfyUI says how long its queue is, and
     * waits until the pool's count of the queue comes from there.
     */
    readonly followQueue: Effect.Effect<void, ComfyRequestError>
    readonly readTemplate: Templates.Templates["Service"]["read"]
  }
>()("effect-comfy/pool/internal/BackendEntry") {}

const makeHandle = (id: BackendId, bindCallbacks: Effect.Effect<BackendCallbacks>) =>
  Effect.gen(function* () {
    const connection = yield* ComfyConnection.ComfyConnection
    const http = yield* ComfyHttp.ComfyHttp
    const prompts = yield* Prompts.Prompts
    const files = yield* Files.Files
    const assets = yield* Assets.Assets
    const nodeClasses = yield* NodeClasses.NodeClasses
    const templates = yield* Templates.Templates
    const logs = yield* Logs.Logs
    const callbacks = yield* bindCallbacks

    // Reading `connection.state` never opens the WebSocket; it tracks live
    // connection transitions as soon as anything opens it.
    yield* Stream.runForEach(connection.state, (state) => callbacks.onConnectionState(state)).pipe(Effect.forkScoped)

    // Once anything opens the WebSocket (here, with `eagerConnect`), ComfyUI
    // says over it how long its queue is, at each change. What it said as it
    // opened may be missed, so the queue is also read once.
    const counted = yield* Latch.make(false)
    const onceConnected = Effect.eventually(
      Effect.andThen(
        Stream.runHead(
          Stream.filter(connection.state, (state) => ComfyConnection.ConnectionState.guards.Connected(state))
        ),
        connection.events
      )
    )
    const watchQueue = Effect.gen(function* () {
      const events = yield* callbacks.eagerConnect
        ? connection.events.pipe(Effect.catch(() => onceConnected))
        : onceConnected
      yield* Effect.ignore(
        Effect.flatMap(prompts.queue, ({ pending, running }) =>
          callbacks.onQueueRemaining(running.length + pending.length)
        )
      )
      yield* counted.open
      yield* Stream.runForEach(Stream.fromSubscription(events), (event) =>
        ServerEvent.guards.Status(event) ? callbacks.onQueueRemaining(event.queueRemaining) : Effect.void
      )
    })
    yield* Effect.forkScoped(watchQueue)

    const procedures = withFileOrigins(
      id,
      makeProcedures({ connection, http, prompts, files, assets, nodeClasses, templates, logs })
    )

    return BackendEntry.of({
      id,
      connection,
      procedures: checkingWorkflows<never, never>(procedures),
      followQueue: Effect.scoped(Effect.andThen(connection.events, counted.await)),
      readTemplate: templates.read
    })
  })

const bundleOverConnection = (
  id: BackendId,
  previewStore: Previews.PreviewStore["Service"],
  bindCallbacks: Effect.Effect<BackendCallbacks>
): Layer.Layer<BackendEntry, never, ComfyConnection.ComfyConnection> => {
  const stack = Templates.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(Prompts.layer, Files.layer, Assets.layer, NodeClasses.layer, Logs.layer)),
    Layer.provideMerge(ComfyHttp.layer),
    Layer.provide(Layer.succeed(Previews.PreviewStore, previewStore))
  )
  return Layer.effect(BackendEntry, makeHandle(id, bindCallbacks)).pipe(Layer.provide(stack))
}

/**
 * Builds a `Layer.fresh` backend layer from `ComfyConnection.Options` so every
 * key in `LayerMap` gets its own `MemoMap`, connection, `PubSub`, and node
 * classes while sharing outer platform services and `previewStore`. The
 * `Reactivity` is one of those: a layer that built its own in here would
 * invalidate queries nobody made.
 */
export const makeBackendLayer = (
  id: BackendId,
  options: ComfyConnection.Options,
  previewStore: Previews.PreviewStore["Service"],
  bindCallbacks: Effect.Effect<BackendCallbacks>
): Layer.Layer<BackendEntry, never, BackendPlatform> =>
  Layer.fresh(
    bundleOverConnection(id, previewStore, bindCallbacks).pipe(
      Layer.provide(ComfyConnection.layerWithoutReactivity(options))
    )
  )

/**
 * Builds a `Layer.fresh` backend layer over an already-provided
 * `ComfyConnection` (used by `ComfyBackends.layerFromConnection`).
 */
export const makeBackendLayerFromConnection = (
  id: BackendId,
  connection: ComfyConnection.ComfyConnection["Service"],
  previewStore: Previews.PreviewStore["Service"],
  bindCallbacks: Effect.Effect<BackendCallbacks>
): Layer.Layer<BackendEntry> =>
  Layer.fresh(
    bundleOverConnection(id, previewStore, bindCallbacks).pipe(
      Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection))
    )
  )
