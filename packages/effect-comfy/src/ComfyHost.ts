/**
 * Serves `ComfyRpcs` over a WebSocket so other processes (a frontend, a
 * remote CLI, `ComfyClient.layerRemote`) can call ComfyUI through this one.
 *
 * Every call needs `authorization: Bearer <token>`, and defects reach the
 * caller as "Internal error" (see `RpcGuards`). An `ErrorStatus` reaches the
 * caller without ComfyUI's `body`, which can name ComfyUI's address. Over the WebSocket the
 * header is read from the upgrade request, so a client sends it once, on
 * connect.
 *
 * ```ts
 * const Host = ComfyHost.layer({ token }).pipe(
 *   Layer.provide(ComfyConnection.layer({ baseUrl })),
 *   HttpRouter.serve,
 *   Layer.provide(NodeHttpServer.layer(createServer, { port: 8189 }))
 * )
 * ```
 *
 * @since 0.0.0
 */
import { Layer, type Redacted } from "effect"
import type { HttpRouter } from "effect/http"
import { RpcSerialization, RpcServer } from "effect/rpc"
import type { ComfyConnection } from "./ComfyConnection.ts"
import * as ComfyHandlers from "./ComfyHandlers.ts"
import * as ComfyHttp from "./internal/http.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import * as RpcGuards from "./RpcGuards.ts"

/**
 * `ComfyRpcs` as the host serves it: behind the bearer token check and with
 * defect messages hidden. Remote clients use this group, so they can decode
 * `Unauthorized`.
 *
 * @since 0.0.0
 * @category groups
 */
export class HostRpcs extends ComfyRpcs.middleware(RpcGuards.HideDefects).middleware(RpcGuards.BearerToken) {}

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  /** The token every caller must send as `authorization: Bearer <token>`. */
  readonly token: Redacted.Redacted
  /** Where the WebSocket is served. Defaults to `/rpc`. */
  readonly path?: HttpRouter.PathInput | undefined
}

/**
 * Adds the RPC WebSocket route to the `HttpRouter`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyConnection> =>
  RpcServer.layerHttp({ group: HostRpcs, path: options.path ?? "/rpc", protocol: "websocket" }).pipe(
    Layer.provide([
      ComfyHandlers.layer.pipe(Layer.provide(Layer.succeed(ComfyHttp.KeepErrorBodies, false))),
      RpcGuards.layerHideDefects,
      RpcGuards.layerBearerToken(options.token),
      RpcSerialization.layerJson
    ])
  )
