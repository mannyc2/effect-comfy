/**
 * The environment variables the commands read.
 */
import { Config } from "effect"

const comfyUrl = Config.URL("COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188")))

/** `COMFY_HOST_TOKEN`: the host's token, for both sides. */
export const hostToken = Config.option(Config.Redacted("COMFY_HOST_TOKEN"))

/** Where the calls go: ComfyUI, or a `comfy serve` host, and as which user. */
export const endpoints = Config.all({
  baseUrl: comfyUrl,
  host: Config.option(Config.URL("COMFY_HOST_URL")),
  token: hostToken,
  user: Config.option(Config.String("COMFYUI_USER"))
})
