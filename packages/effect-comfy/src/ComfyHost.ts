/**
 * Serves `ComfyRpcs` over a WebSocket so other processes (a frontend, a
 * remote CLI, `ComfyClient.layerRemote`) can call ComfyUI through this one.
 *
 * Every call needs `authorization: Bearer <token>`, and a defect reaches the
 * caller as "Internal error" (see `RpcGuards`) and fails only the call it
 * happened in. An `ErrorStatus` reaches the caller without ComfyUI's `body`,
 * which can name ComfyUI's address, and validation `nodeErrors` reach the
 * caller without Python `traceback` entries, which carry server paths. Over
 * the WebSocket the header is read from the upgrade request, so a client
 * sends it once, on connect.
 *
 * A `Run` or `RunTemplate` whose caller's socket closes, or that the host
 * stops as it shuts down, is treated as one whose ComfyUI stopped answering:
 * its prompt is left on ComfyUI when the caller can find it again (it gave a
 * `promptId`, or got `Queued`), for a `Run` with that id to follow to its
 * end, and cancelled otherwise. A call the client interrupts (the stream
 * taken from, or interrupted) cancels its prompt, as in process.
 *
 * ```ts
 * const Host = ComfyHost.layer({ token }).pipe(
 *   Layer.provide(ComfyConnection.layer({ baseUrl })),
 *   HttpRouter.serve,
 *   Layer.provide(NodeHttpServer.layer(createServer, { port: 8189, host: "127.0.0.1" }))
 * )
 * ```
 *
 * @since 0.0.0
 */
import { Array, Cause, Layer, type Redacted } from "effect"
import type { HttpRouter } from "effect/http"
import { RpcSchema, RpcSerialization, RpcServer } from "effect/rpc"
import type { ComfyConnection } from "./ComfyConnection.ts"
import * as ComfyHandlers from "./ComfyHandlers.ts"
import * as ComfyHttp from "./internal/http.ts"
import * as Prompts from "./internal/prompts.ts"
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
export class HostRpcs extends ComfyRpcs.middleware(RpcGuards.BearerToken).middleware(RpcGuards.HideDefects) {}

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  /**
   * The token every caller must send as `authorization: Bearer <token>`. The
   * layer dies when it is empty, has leading or trailing whitespace, or
   * contains an ASCII control character.
   */
  readonly token: Redacted.Redacted
  /** Where the WebSocket is served. Defaults to `/rpc`. */
  readonly path?: HttpRouter.PathInput | undefined
}

// A call stopped without its client asking: the client's socket closed, or
// the host is shutting down. The server marks an interrupt the client sends
// with `ClientAbort`.
const callerGone = (cause: Cause.Cause<unknown>): boolean =>
  Cause.hasInterruptsOnly(cause) &&
  !Array.some(
    cause.reasons,
    (reason) => Cause.isInterruptReason(reason) && reason.annotations.has(RpcSchema.ClientAbort.key)
  )

/**
 * Adds the RPC WebSocket route to the `HttpRouter`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyConnection> =>
  RpcServer.layerHttp({
    group: HostRpcs,
    path: options.path ?? "/rpc",
    protocol: "websocket",
    // Otherwise a defect in one call is sent to the whole socket, and the
    // client fails every other call on it, the streams it follows included.
    disableFatalDefects: true
  }).pipe(
    Layer.provide([
      ComfyHandlers.layer.pipe(
        Layer.provide([
          Layer.succeed(ComfyHttp.KeepErrorBodies, false),
          Layer.succeed(Prompts.KeepTracebacks, false),
          Layer.succeed(Prompts.CallerGone, (cause) => callerGone(cause))
        ])
      ),
      RpcGuards.layerHideDefects,
      RpcGuards.layerBearerToken(options.token),
      RpcSerialization.layerJson
    ])
  )
