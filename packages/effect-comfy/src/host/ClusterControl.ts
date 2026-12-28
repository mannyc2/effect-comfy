/**
 * A client that watches and manages the pool of a `MultiHost`: its backends,
 * their queues and history, and draining them (`ClusterRpcs`).
 *
 * - `layer` manages the pool of this process.
 * - `layerRemote` / `layerRemoteHttp` manage the one behind a `MultiHost`.
 *
 * To run prompts there, call the host with `ComfyClient.layerRemote`, or with
 * `ComfyPool.layerRemote`, which keeps the pool's errors as they are.
 *
 * @since 0.0.13
 */
import { Cause, Context, Effect, Layer, Stream, String } from "effect"
import type { HttpClient } from "effect/http"
import { RpcClient, RpcClientError, type RpcGroup } from "effect/rpc"
import type { Socket } from "effect/socket"
import type * as ComfyClient from "../ComfyClient.ts"
import { type Client, erase, flatClient } from "../internal/erasedRpc.ts"
import { whileOpen } from "../internal/clientClosed.ts"
import * as InProcess from "../internal/inProcess.ts"
import { httpProtocolLayer, mapFlatClientErrors, socketProtocolLayer } from "../internal/remoteClient.ts"
import type { ComfyBackends } from "../pool/ComfyBackends.ts"
import { resolvePoolRuntime } from "../pool/internal/runtime.ts"
import { AllClusterRpcs, HostAllClusterRpcs } from "./ClusterRpcs.ts"
import { makeClusterHandlers } from "./internal/clusterHandlers.ts"

/**
 * Flat RPC client for `ClusterRpcs.HostAllClusterRpcs` (the 8 read-only
 * cluster observability procedures plus 3 admin control-plane procedures).
 *
 * A remote one fails with `RpcClientError` when the host cannot be reached or
 * its answer read, kept apart from the `ComfyRequestError` a procedure
 * declares for a backend's ComfyUI: `comfy backends` reports the host, not
 * ComfyUI, as unreachable. A bare status the host answered (401 for a refused
 * token, 403 for a refused `Origin` or a proxy's refusal, 413 for a body past
 * `maxBodySize`) is kept on that error as `reason.cause`, an
 * `HttpClientError.StatusCodeError`: read it from `reason.cause.response.status`.
 * Over the WebSocket the host refuses before the upgrade, and the status is there
 * only when an `HttpClient` is provided as well (see `ComfyClient.layerRemote`). A host
 * without these procedures (a `ComfyHost`, or a `MultiHost` with `cluster` off)
 * is an `RpcClientError` too, with an `RpcClientDefect` that says so.
 *
 * @since 0.0.3
 * @category services
 */
export class ClusterControl extends Context.Service<
  ClusterControl,
  Client<RpcGroup.Rpcs<typeof HostAllClusterRpcs>, RpcClientError.RpcClientError>
>()("effect-comfy/host/ClusterControl") {}

// A host without the cluster procedures answers a call of one with a defect, as
// a server with a bug does.
const tellingNoCluster = <E>(cause: Cause.Cause<E>): Effect.Effect<never, E | RpcClientError.RpcClientError> => {
  const defect = Cause.squash(cause)
  return Cause.hasDies(cause) && String.includes(globalThis.String(defect), "Unknown request tag")
    ? Effect.fail(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message:
              "The ComfyUI host has no cluster procedures: it serves a single ComfyUI (comfy serve without --backend), or was started with --no-cluster",
            cause: defect
          })
        })
      )
    : Effect.failCause(cause)
}

const makeControlLayer = <R>(
  protocol: Layer.Layer<RpcClient.Protocol, never, R>
): Layer.Layer<ClusterControl, never, R> =>
  Layer.effect(
    ClusterControl,
    Effect.map(whileOpen(RpcClient.make(HostAllClusterRpcs, { flatten: true })), (client) => {
      const call = erase(client)
      return flatClient<RpcGroup.Rpcs<typeof HostAllClusterRpcs>, RpcClientError.RpcClientError>(
        (tag, payload, options) => {
          const result = call(tag, payload, options)
          return Stream.isStream(result)
            ? Stream.catchCause(result, (cause) => Stream.fromEffect(tellingNoCluster(cause)))
            : Effect.catchCause(result, (cause) => tellingNoCluster(cause))
        }
      )
    })
  ).pipe(Layer.provide(protocol))

/**
 * Connects to a `MultiHost`'s `/rpc` endpoint and provides `ClusterControl` for
 * cluster observability (`ListBackends`, `WatchBackends`, `GetClusterQueue`,
 * `LocatePrompt`, `GetClusterSystemStats`, `ClusterEvents`) and admin
 * operations (`DrainBackend`, `UndrainBackend`, `ResetCircuit`). A host that
 * cannot be reached fails a call with `RpcClientError`. Provide an
 * `HttpClient` as well to tell a refused token from an unreachable host (see
 * `ClusterControl`).
 *
 * Pass the admin token in `options.token` when calling admin procedures against
 * a host that has a separate `adminToken`.
 *
 * @since 0.0.13
 * @category layers
 */
export const layerRemote = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<ClusterControl, never, Socket.WebSocketConstructor> => makeControlLayer(socketProtocolLayer(options))

/**
 * Connects to a `MultiHost` served with `protocol: "http"` and provides
 * `ClusterControl` over an `HttpClient`.
 *
 * @since 0.0.13
 * @category layers
 */
export const layerRemoteHttp = (
  options: ComfyClient.RemoteOptions
): Layer.Layer<ClusterControl, never, HttpClient.HttpClient> => makeControlLayer(httpProtocolLayer(options))

/**
 * In-process `ClusterControl` wired directly to `ComfyBackends` with no network
 * hop or bearer token. It goes by the pool's `PromptDirectory`, where the pool's
 * other clients (`ComfyPool.layerClient`, `MultiHost.layer`) record prompts too.
 *
 * @since 0.0.13
 * @category layers
 */
export const layer: Layer.Layer<ClusterControl, never, ComfyBackends> = Layer.unwrap(
  Effect.map(resolvePoolRuntime(), ({ backends, breaker, directory }) =>
    Layer.effect(
      ClusterControl,
      Effect.map(InProcess.makeClient(AllClusterRpcs), (client) =>
        mapFlatClientErrors<
          RpcGroup.Rpcs<typeof AllClusterRpcs>,
          never,
          RpcGroup.Rpcs<typeof HostAllClusterRpcs>,
          RpcClientError.RpcClientError
        >(client, (error) => Effect.fail(error))
      )
    ).pipe(Layer.provide(AllClusterRpcs.toLayer(AllClusterRpcs.of(makeClusterHandlers(backends, directory, breaker)))))
  )
  // Fresh, so that the control of a second pool does not act on the first one.
).pipe(Layer.fresh)
