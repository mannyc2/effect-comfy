/**
 * Where the calls go, as the environment variables say: ComfyUI itself, or a
 * `comfy serve` host. Nothing connects until a call.
 */
import { type Config, Effect, Layer, Option, type Redacted } from "effect"
import type { HttpClient } from "effect/http"
import type { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection } from "effect-comfy"
import { ClusterClient } from "effect-comfy/host"
import { clientToken, comfyEndpoint, hostToken, hostUrl } from "./config.ts"

/**
 * ComfyUI at `COMFYUI_URL`, as `COMFYUI_USER`: what single-backend `serve`
 * serves, and what the client calls when `COMFY_HOST_URL` is unset.
 */
export const layerConnection: Layer.Layer<
  ComfyConnection.ComfyConnection,
  Config.ConfigError,
  HttpClient.HttpClient | Socket.WebSocketConstructor
> = Layer.unwrap(
  Effect.map(comfyEndpoint, ({ baseUrl, user }) =>
    ComfyConnection.layer({ baseUrl, user: Option.getOrUndefined(user) })
  )
)

const clientLayer = (
  token: Effect.Effect<Option.Option<Redacted.Redacted>, Config.ConfigError>
): Layer.Layer<ComfyClient.ComfyClient, Config.ConfigError, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* hostUrl
      if (Option.isNone(host)) {
        return ComfyClient.layerFromConnection.pipe(Layer.provide(layerConnection))
      }
      return ClusterClient.layerComfyClient({ url: host.value.href, token: Option.getOrUndefined(yield* token) })
    })
  )

/**
 * The client of every command but `serve`, `backends` and `subscribe-logs`:
 * the host at `COMFY_HOST_URL` (supporting both single-backend `ComfyHost` and
 * multi-backend `MultiHost` via `ClusterClient.layerComfyClient`), with
 * `COMFY_HOST_TOKEN`, when set, and ComfyUI over `layerConnection` otherwise.
 * It never sends `COMFY_HOST_ADMIN_TOKEN`, which these commands do not need.
 */
export const layerClient: Layer.Layer<
  ComfyClient.ComfyClient,
  Config.ConfigError,
  HttpClient.HttpClient | Socket.WebSocketConstructor
> = clientLayer(hostToken)

/**
 * The client of `subscribe-logs`: `layerClient`, but with
 * `COMFY_HOST_ADMIN_TOKEN` first, since a host with an admin token serves
 * ComfyUI's log to that token alone.
 */
export const layerLogClient: Layer.Layer<
  ComfyClient.ComfyClient,
  Config.ConfigError,
  HttpClient.HttpClient | Socket.WebSocketConstructor
> = clientLayer(clientToken({ preferAdmin: true }))
