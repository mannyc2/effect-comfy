/**
 * The environment variables the commands read.
 */
import { Array, Config, Effect, Option, Record, Result, Schema, SchemaGetter, SchemaIssue, String } from "effect"
import { CliError } from "effect/cli"
import { PoolSchema } from "effect-comfy/pool"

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

const decodeBackendId = Schema.decodeUnknownOption(PoolSchema.BackendId)
const decodeHttpUrl = Schema.decodeUnknownOption(HttpUrlFromString)

/**
 * Parses `id=http(s)://url` entries into a validated map of `BackendId` → `URL`,
 * rejecting duplicates and never echoing raw URLs or credentials in error messages.
 */
export const parseBackendEntries = (
  entries: ReadonlyArray<string>,
  source: string
): Result.Result<Record<PoolSchema.BackendId, URL>, string> => {
  if (!Array.isReadonlyArrayNonEmpty(entries)) {
    return Result.fail("must contain at least one id=url entry")
  }
  const pairs: Array<readonly [PoolSchema.BackendId, URL]> = []
  const seen = new Set<string>()
  for (const [i, entry] of entries.entries()) {
    const eq = String.indexOf(entry, "=")
    if (Option.isNone(eq)) {
      return Result.fail("expected id=http(s)://url")
    }
    const rawId = String.trim(String.slice(entry, 0, eq.value))
    const rawUrl = String.trim(String.slice(entry, eq.value + 1))
    const id = decodeBackendId(rawId)
    if (Option.isNone(id)) {
      // Never echo untrusted strings that look like URLs/credentials (e.g.
      // when `id=` was omitted before a URL containing `?k=v`).
      const safeId = rawId.length > 0 && rawId.length <= 64 && !/[:/@?#\s]/.test(rawId)
      return Result.fail(safeId ? `invalid backend id "${rawId}"` : `invalid backend id in ${source} entry #${i + 1}`)
    }
    if (seen.has(id.value)) {
      return Result.fail(`duplicate backend id "${id.value}"`)
    }
    const url = decodeHttpUrl(rawUrl)
    if (Option.isNone(url)) {
      return Result.fail(`backend "${id.value}" URL must start with http:// or https://`)
    }
    seen.add(id.value)
    pairs.push([id.value, url.value])
  }
  return Result.succeed(Record.fromEntries(pairs))
}

/**
 * Parses `COMFY_BACKENDS` (`id=url,id2=url2`) into a non-empty map of
 * validated `BackendId` → `http(s)://` `URL`.
 */
const BackendsEnv = Schema.String.pipe(
  Schema.decodeTo(Schema.Record(PoolSchema.BackendId, HttpUrl), {
    decode: SchemaGetter.transformEffect((raw) => {
      const entries = Array.filter(
        Array.map(String.split(raw, ","), (part) => String.trim(part)),
        (part) => !String.isEmpty(part)
      )
      return Result.match(parseBackendEntries(entries, "COMFY_BACKENDS"), {
        onFailure: (message) => Effect.fail(new SchemaIssue.InvalidValue({ message })),
        onSuccess: (record) => Effect.succeed(record)
      })
    }),
    encode: SchemaGetter.forbidden(() => "COMFY_BACKENDS is only decoded")
  })
)

/** `COMFYUI_URL`: where ComfyUI is. */
export const comfyUrl = Config.option(Config.schema(HttpUrl, "COMFYUI_URL"))

/** `COMFY_LOCAL`: the file that says which ComfyUI on this computer to start. */
export const comfyLocal = Config.option(Config.schema(Schema.NonEmptyString, "COMFY_LOCAL"))

/** `COMFY_HOST_TOKEN`: the host's token, for both sides; unset when empty. */
export const hostToken = Config.option(Config.schema(HostToken, "COMFY_HOST_TOKEN"))

/** `COMFY_HOST_ADMIN_TOKEN`: optional separate token for admin cluster RPCs and ComfyUI's log. */
export const adminToken = Config.option(Config.schema(HostToken, "COMFY_HOST_ADMIN_TOKEN"))

/** `COMFY_BACKEND`: optional default `x-comfy-backend` target for client commands. */
export const comfyBackend = Config.option(Config.schema(PoolSchema.BackendId, "COMFY_BACKEND"))

/** `COMFY_BACKENDS`: optional comma-separated `id=url` list for `comfy serve`. */
export const comfyBackends = Config.option(Config.schema(BackendsEnv, "COMFY_BACKENDS"))

/** `COMFYUI_USER`: the user whose saved workflows to use. */
export const comfyUser = Config.option(Config.String("COMFYUI_USER"))

/**
 * `COMFY_RECORD`: whether `comfy run` keeps a record of each run, which it
 * does when this is unset. A value that is not understood turns it off: it was
 * set for a reason, and a run is not to fail over its record.
 */
export const comfyRecord = Config.map(Config.option(Config.String("COMFY_RECORD")), (value) =>
  Option.match(
    Option.filter(value, (text) => !String.isEmpty(text)),
    { onNone: () => true, onSome: (text) => /^(?:true|yes|on|1)$/i.test(text) }
  )
)

/** `COMFY_HOST_URL`: optional WebSocket URL of a `comfy serve` host. */
export const hostUrl = Config.option(Config.schema(WsUrl, "COMFY_HOST_URL"))

/** `needed` was used without `COMFY_HOST_URL`, which says where its host is. */
export class MissingHostUrl extends Schema.TaggedError<MissingHostUrl, { readonly brand: unique symbol }>()(
  "MissingHostUrl",
  { needed: Schema.String }
) {
  override get [CliError.userMessage](): string {
    return `${this.needed}: set COMFY_HOST_URL to the ws:// or wss:// URL of a multi-backend comfy serve host`
  }
}

/** `hostUrl` for `needed`, a command or a flag that means nothing without a host. */
export const requiredHostUrl = Effect.fnUntraced(function* (needed: string) {
  const url = yield* hostUrl
  return Option.isSome(url) ? url.value : yield* new MissingHostUrl({ needed })
})

/**
 * The token `backends` and `subscribe-logs` send to the host: one of the two, or the other
 * when that is unset. The second is read only then, so a malformed
 * `COMFY_HOST_ADMIN_TOKEN` does not break a command that has no use for it.
 */
export const clientToken = Effect.fnUntraced(function* (options: { readonly preferAdmin: boolean }) {
  const primary = yield* options.preferAdmin ? adminToken : hostToken
  return Option.isSome(primary) ? primary : yield* options.preferAdmin ? hostToken : adminToken
})
