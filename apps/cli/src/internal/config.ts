/**
 * The environment variables the commands read.
 */
import { Array, Config, Effect, Option, Record, Schema, SchemaGetter, SchemaIssue, String } from "effect"
import { HostSchema } from "effect-comfy/host"

// `gpu.lan:8188` parses as a URL whose scheme is `gpu.lan:`, so a URL alone
// would let a missing `http://` through to the first request.
const isHttpUrl = (url: URL): true | string =>
  url.protocol === "http:" || url.protocol === "https:" || "must start with http:// or https://"

/** HTTP or HTTPS URL schema for `Config.schema` (string-tree decoding). */
export const HttpUrl = Schema.URL.check(Schema.makeFilter((url) => isHttpUrl(url)))

/** HTTP or HTTPS URL schema decoding from JSON/TOML/YAML/CLI strings. */
export const HttpUrlFromString = Schema.URLFromString.check(Schema.makeFilter((url) => isHttpUrl(url)))

// The host's WebSocket, as `comfy serve` prints it.
const WsUrl = Schema.URL.check(
  Schema.makeFilter((url) => url.protocol === "ws:" || url.protocol === "wss:" || "must start with ws:// or wss://")
)

// ASCII control characters (0x00-0x1f and 0x7f) are invalid in HTTP headers.
const hasControlChar = (text: string): boolean =>
  Array.some(String.split(text, ""), (char) =>
    Option.exists(String.charCodeAt(char, 0), (code) => code < 0x20 || code === 0x7f)
  )

// The `authorization` header that carries the token reaches the host without
// the whitespace at its end, and cannot carry ASCII control characters.
const HostToken = Schema.Redacted(
  Schema.Trimmed.check(Schema.makeFilter((text) => !hasControlChar(text) || "must not contain control characters"))
)

const decodeBackendId = Schema.decodeUnknownOption(HostSchema.BackendId)
const decodeHttpUrl = Schema.decodeUnknownOption(HttpUrlFromString)

/**
 * Parses `COMFY_BACKENDS` (`id=url,id2=url2`) into a non-empty map of
 * validated `BackendId` → `http(s)://` `URL`.
 */
const BackendsEnv = Schema.String.pipe(
  Schema.decodeTo(Schema.Record(HostSchema.BackendId, HttpUrl), {
    decode: SchemaGetter.transformEffect((raw) => {
      const entries = Array.filter(
        Array.map(String.split(raw, ","), (part) => String.trim(part)),
        (part) => !String.isEmpty(part)
      )
      if (!Array.isReadonlyArrayNonEmpty(entries)) {
        return Effect.fail(new SchemaIssue.InvalidValue({ message: "must contain at least one id=url entry" }))
      }
      const pairs: Array<readonly [HostSchema.BackendId, URL]> = []
      const seen = new Set<string>()
      for (let i = 0; i < entries.length; i++) {
        const entry = Array.get(entries, i)
        if (Option.isNone(entry)) {
          continue
        }
        const eq = String.indexOf("=")(entry.value)
        if (Option.isNone(eq)) {
          return Effect.fail(new SchemaIssue.InvalidValue({ message: "expected id=http(s)://url" }))
        }
        const rawId = String.trim(String.slice(0, eq.value)(entry.value))
        const rawUrl = String.trim(String.slice(eq.value + 1)(entry.value))
        const id = decodeBackendId(rawId)
        if (Option.isNone(id)) {
          // Never echo untrusted strings that look like URLs/credentials (e.g.
          // when `id=` was omitted before a URL containing `?k=v`).
          const safeId = rawId.length > 0 && rawId.length <= 64 && !/[:/@?#\s]/.test(rawId)
          return Effect.fail(
            new SchemaIssue.InvalidValue({
              message: safeId ? `invalid backend id "${rawId}"` : `invalid backend id in COMFY_BACKENDS entry #${i + 1}`
            })
          )
        }
        if (seen.has(id.value)) {
          return Effect.fail(new SchemaIssue.InvalidValue({ message: `duplicate backend id "${id.value}"` }))
        }
        const url = decodeHttpUrl(rawUrl)
        if (Option.isNone(url)) {
          return Effect.fail(
            new SchemaIssue.InvalidValue({ message: `backend "${id.value}" URL must start with http:// or https://` })
          )
        }
        seen.add(id.value)
        pairs.push([id.value, url.value])
      }
      return Effect.succeed(Record.fromEntries(pairs))
    }),
    encode: SchemaGetter.forbidden(() => "COMFY_BACKENDS is only decoded")
  })
)

const comfyUrl = Config.schema(HttpUrl, "COMFYUI_URL").pipe(Config.withDefault(new URL("http://127.0.0.1:8188")))

/** `COMFY_HOST_TOKEN`: the host's token, for both sides; unset when empty. */
export const hostToken = Config.option(Config.schema(HostToken, "COMFY_HOST_TOKEN"))

/** `COMFY_HOST_ADMIN_TOKEN`: optional separate token for admin cluster RPCs. */
export const adminToken = Config.option(Config.schema(HostToken, "COMFY_HOST_ADMIN_TOKEN"))

/** `COMFY_BACKEND`: optional default `x-comfy-backend` target for client commands. */
export const comfyBackend = Config.option(Config.schema(HostSchema.BackendId, "COMFY_BACKEND"))

/** `COMFY_BACKENDS`: optional comma-separated `id=url` list for `comfy serve`. */
export const comfyBackends = Config.option(Config.schema(BackendsEnv, "COMFY_BACKENDS"))

/** ComfyUI, and the user whose saved workflows to use. */
export const comfyEndpoint = Config.all({
  baseUrl: comfyUrl,
  user: Config.option(Config.String("COMFYUI_USER"))
})

/** `COMFY_HOST_URL`: optional WebSocket URL of a `comfy serve` host. */
export const hostUrl = Config.option(Config.schema(WsUrl, "COMFY_HOST_URL"))

/** The `comfy serve` host the calls go to instead, when one is set, and its token. */
export const hostEndpoint = Config.all({
  host: hostUrl,
  token: hostToken
})
