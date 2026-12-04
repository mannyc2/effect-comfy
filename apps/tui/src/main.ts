/**
 * Runnable entry point for the OpenTUI terminal monitor spike.
 *
 * Reads `COMFY_HOST_URL` / `COMFY_HOST_TOKEN` (remote `ComfyHost`) or
 * `COMFYUI_URL` (direct ComfyUI, default `http://127.0.0.1:8188`).
 *
 * @since 0.0.0
 */
import { NodeRuntime, NodeSocket } from "@effect/platform-node"
import { OpenTuiHost } from "@effect/ui-opentui"
import { Config, Effect, Layer, Option } from "effect"
import { FetchHttpClient } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { ComfyClient } from "effect-comfy"
import { TuiMonitor } from "./TuiMonitor.ts"

const clientConfig = Config.all({
  comfyUrl: Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188"))),
  hostUrl: Config.option(Config.URL("COMFY_HOST_URL")),
  hostToken: Config.option(Config.Redacted("COMFY_HOST_TOKEN"))
})

const layerClient = Layer.unwrap(
  Effect.gen(function* () {
    const { comfyUrl, hostToken, hostUrl } = yield* clientConfig
    return Option.match(hostUrl, {
      onNone: () => ComfyClient.layer({ baseUrl: comfyUrl }),
      onSome: (url) => ComfyClient.layerRemote({ url: url.href, token: Option.getOrUndefined(hostToken) })
    })
  })
).pipe(Layer.provide(Layer.merge(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)))

/**
 * Runs the OpenTUI monitor until the user presses `q` or Ctrl+C.
 *
 * @since 0.0.0
 * @category entry
 */
export const main = (): void => {
  OpenTuiHost.run(TuiMonitor, {}).pipe(Effect.provide(Layer.merge(layerClient, Reactivity.layer)), NodeRuntime.runMain)
}
