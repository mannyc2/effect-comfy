/**
 * Builds an isolated per-backend service bundle inside `Layer.fresh(...)` for
 * `ComfyBackends`'s `LayerMap`.
 *
 * `LayerMap.make` shares one `MemoMap` across all keys, so every non-factory
 * layer (`ComfyHttp.layer`, `Prompts.layer`, `Files.layer`, `Templates.layer`)
 * MUST sit inside `Layer.fresh(...)` to prevent backends from collapsing onto
 * the first backend's connection and `specCache`.
 */
import { Context, Effect, HashSet, Layer, Option, Record, Stream, SynchronizedRef } from "effect"
import type { HttpClient } from "effect/http"
import type { Socket } from "effect/socket"
import * as ComfyConnection from "../../ComfyConnection.ts"
import * as Files from "../../internal/files.ts"
import * as ComfyHttp from "../../internal/http.ts"
import { type BackendProcedures, makeProcedures } from "../../internal/operations.ts"
import * as Previews from "../../internal/previews.ts"
import * as Prompts from "../../internal/prompts.ts"
import * as Templates from "../../internal/templates.ts"
import { ObjectInfo } from "../../workflow/NodeSpec.ts"
import type { BackendId } from "../HostSchema.ts"

/** Direct handle to one isolated ComfyUI backend inside a `ComfyBackends` pool. */
export interface BackendHandle {
  readonly id: BackendId
  readonly connection: ComfyConnection.ComfyConnection["Service"]
  /** Cached set of installed node class names (from `GET /object_info`), refreshed on reconnect. */
  readonly capabilities: Effect.Effect<Option.Option<HashSet.HashSet<string>>>
  /**
   * Direct in-fiber handlers for every procedure in `ComfyRpcs` on this
   * backend (no inner RPC hop, so caller interruption causes and fiber context
   * propagate straight through).
   */
  readonly procedures: BackendProcedures
}

/** Internal service key stored in `ComfyBackends`'s `LayerMap`. */
export class BackendEntry extends Context.Service<BackendEntry, BackendHandle>()(
  "effect-comfy/host/internal/BackendEntry"
) {}

const makeHandle = (
  id: BackendId,
  onConnectionState: (state: ComfyConnection.ConnectionState) => Effect.Effect<void>
) =>
  Effect.gen(function* () {
    const connection = yield* ComfyConnection.ComfyConnection
    const http = yield* ComfyHttp.ComfyHttp
    const prompts = yield* Prompts.Prompts
    const files = yield* Files.Files
    const templates = yield* Templates.Templates

    // Reading `connection.state` never opens the WebSocket; it tracks live
    // connection transitions as soon as anything opens it.
    yield* Stream.runForEach(connection.state, (state) => onConnectionState(state)).pipe(Effect.forkScoped)

    const cachedCapabilities = yield* SynchronizedRef.make<{
      readonly connects: number
      readonly classes: Option.Option<HashSet.HashSet<string>>
    }>({ connects: -1, classes: Option.none() })

    const capabilities: Effect.Effect<Option.Option<HashSet.HashSet<string>>> = Effect.gen(function* () {
      const connects = yield* connection.connects
      const current = yield* SynchronizedRef.updateAndGetEffect(cachedCapabilities, (state) =>
        state.connects === connects && Option.isSome(state.classes)
          ? Effect.succeed(state)
          : http.getJson("/object_info", ObjectInfo).pipe(
              Effect.map((info) => ({
                connects,
                classes: Option.some(HashSet.fromIterable(Record.keys(info)))
              })),
              Effect.catchTag("ComfyRequestError", () => Effect.succeed(state))
            )
      )
      return current.classes
    })

    const procedures = makeProcedures({ connection, http, prompts, files, templates })

    return BackendEntry.of({
      id,
      connection,
      capabilities,
      procedures
    })
  })

const bundleOverConnection = (
  id: BackendId,
  previewStore: Previews.PreviewStore["Service"],
  onConnectionState: (state: ComfyConnection.ConnectionState) => Effect.Effect<void>
): Layer.Layer<BackendEntry, never, ComfyConnection.ComfyConnection> => {
  const stack = Templates.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(Prompts.layer, Files.layer)),
    Layer.provideMerge(ComfyHttp.layer),
    Layer.provide(Layer.succeed(Previews.PreviewStore, previewStore))
  )
  return Layer.effect(BackendEntry, makeHandle(id, onConnectionState)).pipe(Layer.provide(stack))
}

/**
 * Builds a `Layer.fresh` backend layer from `ComfyConnection.Options` so every
 * key in `LayerMap` gets its own `MemoMap`, connection, `PubSub`, and
 * `specCache` while sharing outer platform services and `previewStore`.
 */
export const makeBackendLayer = (
  id: BackendId,
  options: ComfyConnection.Options,
  previewStore: Previews.PreviewStore["Service"],
  onConnectionState: (state: ComfyConnection.ConnectionState) => Effect.Effect<void>
): Layer.Layer<BackendEntry, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  Layer.fresh(
    bundleOverConnection(id, previewStore, onConnectionState).pipe(Layer.provide(ComfyConnection.layer(options)))
  )

/**
 * Builds a `Layer.fresh` backend layer over an already-provided
 * `ComfyConnection` (used by `ComfyBackends.layerFromConnection`).
 */
export const makeBackendLayerFromConnection = (
  id: BackendId,
  connection: ComfyConnection.ComfyConnection["Service"],
  previewStore: Previews.PreviewStore["Service"],
  onConnectionState: (state: ComfyConnection.ConnectionState) => Effect.Effect<void>
): Layer.Layer<BackendEntry> =>
  Layer.fresh(
    bundleOverConnection(id, previewStore, onConnectionState).pipe(
      Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection))
    )
  )
