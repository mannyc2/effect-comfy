/**
 * The environment variables the commands read.
 */
import { Config, Schema } from "effect"

// `gpu.lan:8188` parses as a URL whose scheme is `gpu.lan:`, so a URL alone
// would let a missing `http://` through to the first request.
const HttpUrl = Schema.URL.check(
  Schema.makeFilter(
    (url) => url.protocol === "http:" || url.protocol === "https:" || "must start with http:// or https://"
  )
)

const comfyUrl = Config.schema(HttpUrl, "COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188")))

/** `COMFY_HOST_TOKEN`: the host's token, for both sides. */
export const hostToken = Config.option(Config.Redacted("COMFY_HOST_TOKEN"))

/** ComfyUI, and the user whose saved workflows to use. */
export const comfyEndpoint = Config.all({
  baseUrl: comfyUrl,
  user: Config.option(Config.String("COMFYUI_USER"))
})

/** The `comfy serve` host the calls go to instead, when one is set, and its token. */
export const hostEndpoint = Config.all({
  host: Config.option(Config.URL("COMFY_HOST_URL")),
  token: hostToken
})
