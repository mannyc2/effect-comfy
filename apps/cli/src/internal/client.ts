/**
 * Where the calls go, as the environment variables say: ComfyUI itself, or a
 * `comfy serve` host. Nothing connects until a call.
 */
import { type Config, Effect, Layer, Option, type Redacted } from "effect"
import type { Command } from "effect/cli"
import type { HttpClient } from "effect/http"
import type { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection } from "effect-comfy"
import { ClusterClient } from "effect-comfy/host"
import { LocalComfy } from "effect-comfy/local"
import { clientToken, comfyUser, hostToken, hostUrl } from "./config.ts"
import { comfyTarget, type InvalidLocalFile } from "./local.ts"

type Unreadable = Config.ConfigError | InvalidLocalFile
type Reaching = Command.Environment | HttpClient.HttpClient | Socket.WebSocketConstructor

/**
 * ComfyUI at `COMFYUI_URL`, or else the one `COMFY_LOCAL` tells of, as
 * `COMFYUI_USER`: what single-backend `serve` serves, and what the client calls
 * when `COMFY_HOST_URL` is unset. The one of `COMFY_LOCAL` is started by the first
 * call that finds it stopped.
 */
export const layerConnection: Layer.Layer<ComfyConnection.ComfyConnection, Unreadable, Reaching> = Layer.unwrap(
  Effect.gen(function* () {
    const { baseUrl, local } = yield* comfyTarget
    const user = Option.getOrUndefined(yield* comfyUser)
    return Option.isSome(local) ? LocalComfy.layerLazy(local.value, { user }) : ComfyConnection.layer({ baseUrl, user })
  })
)

const clientLayer = (
  token: Effect.Effect<Option.Option<Redacted.Redacted>, Config.ConfigError>
): Layer.Layer<ComfyClient.ComfyClient, Unreadable, Reaching> =>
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
export const layerClient: Layer.Layer<ComfyClient.ComfyClient, Unreadable, Reaching> = clientLayer(hostToken)

/**
 * The client of `subscribe-logs`: `layerClient`, but with
 * `COMFY_HOST_ADMIN_TOKEN` first, since a host with an admin token serves
 * ComfyUI's log to that token alone.
 */
export const layerLogClient: Layer.Layer<ComfyClient.ComfyClient, Unreadable, Reaching> = clientLayer(
  clientToken({ preferAdmin: true })
)
