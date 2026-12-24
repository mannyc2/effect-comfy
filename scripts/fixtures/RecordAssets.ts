/**
 * Records a ComfyUI started with `--enable-assets --enable-asset-hashing` into
 * `packages/effect-comfy/test/fixtures/comfyui/<version>-assets/`, without
 * Chrome.
 *
 * Waits for ComfyUI's background asset scanner/hasher to go idle before
 * reading initial or run-output assets, and normalizes generated asset UUIDs,
 * ISO timestamps, and pagination cursors so recording twice writes identical
 * files.
 */
import {
  Array,
  Duration,
  Effect,
  FileSystem,
  HashSet,
  MutableHashMap,
  MutableRef,
  Option,
  Path,
  Predicate,
  Record as Rec,
  Schedule,
  Schema,
  String
} from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  type AssetsManifest,
  Body,
  type Exchange,
  type Frame,
  root,
  type Transcript
} from "../../packages/effect-comfy/test/recorded/Recording.ts"
import { colorPrompt, promptId, savedImage } from "./Scenarios.ts"
import { ends, normalization, normalizeStats, type Request, Session, SessionError } from "./Session.ts"
import { Stack } from "./Stack.ts"

const encodePretty = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }))

const Stats = Schema.Struct({
  system: Schema.Struct({
    comfyui_version: Schema.String,
    comfy_package_versions: Schema.Array(Schema.Struct({ name: Schema.String, installed: Schema.String }))
  })
})
const decodeStats = Schema.decodeUnknownEffect(Stats)

const SeedStatus = Schema.Struct({
  state: Schema.String,
  progress: Schema.NullOr(Schema.Unknown)
})
const decodeSeedStatus = Schema.decodeUnknownEffect(Schema.fromJsonString(SeedStatus))

const AssetIdHash = Schema.Struct({
  id: Schema.String,
  hash: Schema.optional(Schema.NullOr(Schema.String))
})
const decodeAssetIdHash = Schema.decodeUnknownEffect(AssetIdHash)

const AssetsList = Schema.Struct({
  assets: Schema.Array(AssetIdHash),
  next_cursor: Schema.optional(Schema.NullOr(Schema.String))
})
const decodeAssetsList = Schema.decodeUnknownEffect(AssetsList)
const decodeAssetsListText = Schema.decodeUnknownEffect(Schema.fromJsonString(AssetsList))

const CursorToken = Schema.StringFromBase64Url.pipe(
  Schema.decodeTo(
    Schema.fromJsonString(
      Schema.Struct({
        s: Schema.String,
        v: Schema.String,
        id: Schema.String,
        o: Schema.String
      })
    )
  )
)
const decodeCursor = Schema.decodeUnknownOption(CursorToken)
const encodeCursor = Schema.encodeOption(CursorToken)

const jsonOf = (step: string, exchange: Exchange): Effect.Effect<unknown, SessionError> =>
  exchange.response.status >= 200 && exchange.response.status < 300 && Body.guards.Json(exchange.response.body)
    ? Effect.succeed(exchange.response.body.value)
    : Effect.fail(new SessionError({ step, message: `answered ${exchange.response.status}` }))

// Two frames of `ColorTransfer` -> `SaveImage`: fast on CPU, produces two
// output assets with distinct timestamps and AssetIds on executed/history/jobs.
export const assetsPrompt = colorPrompt({ frames: 2, size: 64, method: "histogram", prefix: "fixture" })

/** Fixed non-existent asset UUID used in 404 exchanges (never remapped). */
export const missingAssetId = "00000000-0000-4000-b000-000000000099"

/** Fixed non-existent BLAKE3 hash used in 404 exchanges. */
export const missingAssetHash = `blake3:${String.repeat("0", 64)}`

/** Fixed mismatched BLAKE3 hash used in HASH_MISMATCH exchanges. */
export const wrongAssetHash = `blake3:${String.repeat("f", 64)}`

// Deterministic uploaded files, all with strictly distinct byte lengths so
// size-sorted queries have a unique order independent of random UUIDs.
const alphaPng = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49,
  0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
])
const betaSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>')
const gammaBin = new TextEncoder().encode("fixture-binary-payload-gamma")
const orphanBin = new TextEncoder().encode("fixture-no-root-tag-payload")
const emptyPng = new Uint8Array(0)

const assetsNormalization: ReadonlyArray<string> = [
  ...normalization({ editor: false }),
  "Random asset UUIDs are replaced in order of first appearance by 00000000-0000-4000-a000-000000000001, ...0002, etc.",
  "Asset ISO timestamps (created_at, updated_at, last_access_time) are fixed to 2025-11-24T16:00:00.500000.",
  "Asset pagination cursors (next_cursor and after= query parameters) have their asset id remapped and time values fixed to 1764000000500000."
]

const fixedAssetUuid = (n: number) => `00000000-0000-4000-a000-${String.padStart(`${n}`, 12, "0")}`
const fixedAssetTime = "2025-11-24T16:00:00.500000"
const fixedCursorMicros = "1764000000500000"
const fixedUuids = HashSet.make(promptId(1), promptId(2), missingAssetId)
const assetTimeKeys = HashSet.make("created_at", "updated_at", "last_access_time")
const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const isoTimePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/

const makeNormalizer = () => {
  const uuids = MutableHashMap.empty<string, string>()
  const next = MutableRef.make(1)

  const mapUuid = (raw: string): string => {
    const lower = String.toLowerCase(raw)
    if (HashSet.has(fixedUuids, lower)) {
      return lower
    }
    return Option.getOrElse(MutableHashMap.get(uuids, lower), () => {
      const assigned = fixedAssetUuid(MutableRef.getAndUpdate(next, (n) => n + 1))
      MutableHashMap.set(uuids, lower, assigned)
      return assigned
    })
  }

  const normalizeCursor = (token: string): string =>
    Option.match(decodeCursor(token), {
      onNone: () => token,
      onSome: (payload) => {
        const mapped = {
          s: payload.s,
          v: HashSet.has(assetTimeKeys, payload.s) ? fixedCursorMicros : payload.v,
          id: mapUuid(payload.id),
          o: payload.o
        }
        return Option.getOrElse(encodeCursor(mapped), () => token)
      }
    })

  const normalizeString = (text: string, key = ""): string => {
    if (key === "next_cursor") {
      return normalizeCursor(text)
    }
    if (HashSet.has(assetTimeKeys, key) && isoTimePattern.test(text)) {
      return fixedAssetTime
    }
    const matches = Array.dedupe(Array.map(Array.fromIterable(String.matchAll(text, uuidPattern)), (match) => match[0]))
    return Array.reduce(matches, text, (acc, match) => String.replaceAll(acc, match, mapUuid(match)))
  }

  const normalizeUrl = (url: string): string => {
    const afterMatch = /([?&]after=)([^&]+)/.exec(url)
    const withCursor =
      afterMatch === null
        ? url
        : String.replace(
            url,
            `${afterMatch[1]}${afterMatch[2]}`,
            `${afterMatch[1]}${encodeURIComponent(normalizeCursor(decodeURIComponent(afterMatch[2] ?? "")))}`
          )
    return normalizeString(withCursor)
  }

  const normalizeValue = (value: unknown, key = ""): unknown => {
    if (Predicate.isString(value)) {
      return normalizeString(value, key)
    }
    if (Array.isArray(value)) {
      return Array.map(value, (item) => normalizeValue(item))
    }
    if (Predicate.isObject(value)) {
      return Rec.map(value, (item, name) => normalizeValue(item, name))
    }
    return value
  }

  const normalizeBody = (body: Body): Body =>
    Body.match(body, {
      Json: ({ value }) => Body.cases.Json.make({ value: normalizeValue(value) }),
      Text: ({ value }) => Body.cases.Text.make({ value: normalizeString(value) }),
      Bytes: () => body,
      Empty: () => body
    })

  const normalizeExchange = (exchange: Exchange): Exchange => ({
    ...exchange,
    request: {
      ...exchange.request,
      url: normalizeUrl(exchange.request.url),
      ...(exchange.request.body === undefined ? {} : { body: normalizeBody(exchange.request.body) })
    },
    response: {
      ...exchange.response,
      body: normalizeBody(exchange.response.body)
    }
  })

  const normalizeFrame = (frame: Frame): Frame =>
    "binary" in frame
      ? {
          binary: {
            ...frame.binary,
            ...(frame.binary.metadata === undefined ? {} : { metadata: normalizeValue(frame.binary.metadata) })
          }
        }
      : { type: frame.type, data: normalizeValue(frame.data) }

  const normalizeTranscript = (transcript: Transcript): Transcript => ({
    ...transcript,
    frames: Array.map(transcript.frames, (frame) => normalizeFrame(frame)),
    exchanges: Array.map(transcript.exchanges, (exchange) => normalizeExchange(exchange))
  })

  return { normalizeExchange, normalizeTranscript }
}

const pollTimeout = Duration.seconds(60)
const pollSchedule = Schedule.upTo(Schedule.spaced("200 millis"), { duration: pollTimeout })

// Unrecorded wait for ComfyUI's background asset scanner/hasher to finish.
const waitForSeeder = (base: URL, requireProgress: boolean) =>
  Effect.gen(function* () {
    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const check = http.execute(HttpClientRequest.get(new URL("api/assets/seed/status", base))).pipe(
      Effect.flatMap((response) => response.text),
      Effect.flatMap((text) => decodeSeedStatus(text)),
      Effect.filterOrFail(
        (status) => status.state === "IDLE" && (!requireProgress || status.progress !== null),
        (status) => new SessionError({ step: "wait for asset seeder", message: `state is ${status.state}` })
      ),
      Effect.mapError((error) => new SessionError({ step: "wait for asset seeder", message: error.message }))
    )
    yield* Effect.retry(check, pollSchedule)
  })

// Unrecorded wait until all `expected` output assets have been hashed in the background.
const waitForOutputHashes = (base: URL, expected: number) =>
  Effect.gen(function* () {
    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const check = http.execute(HttpClientRequest.get(new URL("api/assets?tags_all=output&limit=100", base))).pipe(
      Effect.flatMap((response) => response.text),
      Effect.flatMap((text) => decodeAssetsListText(text)),
      Effect.filterOrFail(
        (page) =>
          page.assets.length >= expected &&
          Array.every(page.assets, (asset) => Predicate.isString(asset.hash) && !String.isEmpty(asset.hash)),
        () => new SessionError({ step: "wait for output asset hashes", message: "hashes not ready" })
      ),
      Effect.mapError((error) => new SessionError({ step: "wait for output asset hashes", message: error.message }))
    )
    yield* Effect.retry(check, pollSchedule)
  })

const requireAsset = (step: string, exchange: Exchange) =>
  jsonOf(step, exchange).pipe(
    Effect.flatMap((body) =>
      Effect.mapError(decodeAssetIdHash(body), (error) => new SessionError({ step, message: error.message }))
    )
  )

const requireCursor = (step: string, exchange: Exchange) =>
  jsonOf(step, exchange).pipe(
    Effect.flatMap((body) =>
      Effect.mapError(decodeAssetsList(body), (error) => new SessionError({ step, message: error.message }))
    ),
    Effect.flatMap((page) =>
      Predicate.isString(page.next_cursor)
        ? Effect.succeed(page.next_cursor)
        : Effect.fail(new SessionError({ step, message: "missing next_cursor" }))
    )
  )

/** Records ComfyUI with `--enable-assets --enable-asset-hashing` and returns the folder it wrote. */
export const recordAssets = Effect.fn("recordAssets")(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const session = yield* Session
  const stack = yield* Stack

  const stats = yield* Effect.flatMap(
    session.exchange("system stats", { method: "GET", url: "/system_stats" }),
    (made) => jsonOf("system stats", made.exchange)
  )
  const { system } = yield* decodeStats(stats)

  // Wait for startup scan of `/run/comfyui/input` (`example.png`) + hashing.
  yield* waitForSeeder(stack.comfyui, true)

  const preExchanges: Array<Exchange> = []
  const keepPre = (name: string, request: Request) =>
    Effect.tap(session.exchange(name, request), ({ exchange }) =>
      Effect.sync(() => {
        preExchanges.push(exchange)
      })
    )

  yield* keepPre("features", { method: "GET", url: "/features" })
  yield* keepPre("assets at startup", { method: "GET", url: "/api/assets?sort=name&order=asc" })

  // Run `success` and `cached` scenarios so outputs carry real AssetIds.
  const runScenario = (scenario: string, description: string, id: string) =>
    Effect.map(
      session.transcript(`fixtures-assets-${scenario}`, (messages, exchange) =>
        Effect.gen(function* () {
          yield* exchange(`queue ${id}`, {
            method: "POST",
            url: "/prompt",
            json: { prompt: assetsPrompt, prompt_id: id, client_id: `fixtures-assets-${scenario}`, extra_data: {} }
          })
          yield* messages.until(`the end of the ${scenario} prompt`, ends(id))
        })
      ),
      (recorded): Transcript => ({
        scenario,
        description,
        clientId: `fixtures-assets-${scenario}`,
        prompts: { [id]: assetsPrompt },
        ...recorded
      })
    )

  const successTranscript = yield* runScenario(
    "success",
    "A prompt that runs with assets enabled: SaveImage writes two images and reports their AssetIds in executed messages.",
    promptId(1)
  )
  // Wait for background output hashing before starting `cached`, so the seeder
  // is idle and does not emit timing-dependent `assets.seed.paused`/`resumed` frames.
  yield* waitForSeeder(stack.comfyui, false)
  yield* waitForOutputHashes(stack.comfyui, 2)

  const cachedTranscript = yield* runScenario(
    "cached",
    "The same prompt again with assets enabled: cached outputs create new asset records pointing to the existing files.",
    promptId(2)
  )
  const transcripts: ReadonlyArray<Transcript> = [successTranscript, cachedTranscript]

  // Wait for cached output records to settle and have hashes populated.
  yield* waitForSeeder(stack.comfyui, false)
  yield* waitForOutputHashes(stack.comfyui, 4)

  const saved = yield* session.exchange("a saved image", {
    method: "GET",
    url: `/view?filename=${savedImage}&type=output&subfolder=`
  })
  const savedExchange: Exchange = {
    ...saved.exchange,
    response: {
      ...saved.exchange.response,
      body: Body.cases.Bytes.make({ size: saved.bytes.length, file: savedImage })
    }
  }

  const postExchanges: Array<Exchange> = [savedExchange]
  const keep = (name: string, request: Request) =>
    Effect.map(session.exchange(name, request), ({ exchange }) => {
      postExchanges.push(exchange)
      return exchange
    })

  // Run outputs with real AssetIds.
  yield* keep("history of the success prompt", { method: "GET", url: `/history/${promptId(1)}` })
  yield* keep("history of the cached prompt", { method: "GET", url: `/history/${promptId(2)}` })
  yield* keep("jobs", { method: "GET", url: "/api/jobs" })
  yield* keep("the success job", { method: "GET", url: `/api/jobs/${promptId(1)}` })
  yield* keep("the cached job", { method: "GET", url: `/api/jobs/${promptId(2)}` })
  yield* keep("output assets", { method: "GET", url: "/api/assets?tags_all=output&sort=created_at&order=asc" })

  // Legacy `/upload/image` with assets enabled also returns an `asset` object.
  yield* keep("upload an image with assets", {
    method: "POST",
    url: "/upload/image",
    form: { image: { name: savedImage, bytes: saved.bytes }, type: "input" }
  })

  // Upload deterministic assets covering distinct MIME types, sizes, tags, metadata, preview_id, and dedup.
  const alpha = yield* requireAsset(
    "upload a png asset",
    yield* keep("upload a png asset", {
      method: "POST",
      url: "/api/assets",
      form: {
        file: { name: "alpha.png", bytes: alphaPng, contentType: "image/png" },
        tags: '["input","fixture","alpha"]',
        name: "alpha.png",
        user_metadata: '{"score":1,"nested":{"ok":true},"empty":null}'
      }
    })
  )
  const alphaHash = Predicate.isString(alpha.hash)
    ? alpha.hash
    : yield* new SessionError({ step: "upload a png asset", message: "missing hash" })

  const beta = yield* requireAsset(
    "upload an svg asset with a comma tag",
    yield* keep("upload an svg asset with a comma tag", {
      method: "POST",
      url: "/api/assets",
      form: {
        file: { name: "beta.svg", bytes: betaSvg, contentType: "image/svg+xml" },
        tags: '["input","fixture","beta","a, b"]',
        name: "beta.svg",
        mime_type: "image/svg+xml"
      }
    })
  )

  yield* keep("upload a binary asset with preview", {
    method: "POST",
    url: "/api/assets",
    form: {
      file: { name: "gamma.bin", bytes: gammaBin, contentType: "application/octet-stream" },
      tags: '["input","fixture","gamma"]',
      name: "gamma.bin",
      preview_id: alpha.id
    }
  })

  yield* keep("upload duplicate bytes with matching hash", {
    method: "POST",
    url: "/api/assets",
    form: {
      file: { name: "alpha.png", bytes: alphaPng, contentType: "image/png" },
      tags: '["input","fixture","dup"]',
      name: "alpha-dup.png",
      hash: alphaHash
    }
  })

  // Hash checks & from-hash creation.
  yield* keep("hash exists", { method: "HEAD", url: `/api/assets/hash/${alphaHash}` })
  yield* keep("hash missing", { method: "HEAD", url: `/api/assets/hash/${missingAssetHash}` })
  yield* keep("hash invalid", { method: "HEAD", url: "/api/assets/hash/not-a-hash" })

  const linked = yield* requireAsset(
    "create asset from hash",
    yield* keep("create asset from hash", {
      method: "POST",
      url: "/api/assets/from-hash",
      json: {
        hash: alphaHash,
        name: "from-hash.png",
        tags: ["input", "fixture", "linked"],
        user_metadata: { origin: "hash" }
      }
    })
  )
  yield* keep("create asset from missing hash", {
    method: "POST",
    url: "/api/assets/from-hash",
    json: { hash: missingAssetHash, name: "missing.png", tags: ["input"] }
  })
  yield* keep("create asset from invalid hash", {
    method: "POST",
    url: "/api/assets/from-hash",
    json: { hash: "not-a-hash", name: "bad.png", tags: ["input"] }
  })

  // Reading metadata and content (including SVG forced to application/octet-stream).
  yield* keep("get an asset", { method: "GET", url: `/api/assets/${alpha.id}` })
  yield* keep("get a missing asset", { method: "GET", url: `/api/assets/${missingAssetId}` })
  yield* keep("get png asset content", { method: "GET", url: `/api/assets/${alpha.id}/content` })
  yield* keep("get svg asset content", { method: "GET", url: `/api/assets/${beta.id}/content` })
  yield* keep("get missing asset content", { method: "GET", url: `/api/assets/${missingAssetId}/content` })

  // Updating metadata, name, preview_id, and refusals.
  yield* keep("update an asset", {
    method: "PUT",
    url: `/api/assets/${alpha.id}`,
    json: { name: "alpha-renamed.png", user_metadata: { score: 2, list: [1, "x"], nil: null }, preview_id: beta.id }
  })
  yield* keep("update an asset with itself as preview", {
    method: "PUT",
    url: `/api/assets/${alpha.id}`,
    json: { preview_id: alpha.id }
  })
  yield* keep("update an asset with a missing preview", {
    method: "PUT",
    url: `/api/assets/${alpha.id}`,
    json: { preview_id: missingAssetId }
  })
  yield* keep("update a missing asset", {
    method: "PUT",
    url: `/api/assets/${missingAssetId}`,
    json: { name: "nope.png" }
  })

  // Adding and removing tags.
  yield* keep("add tags", {
    method: "POST",
    url: `/api/assets/${alpha.id}/tags`,
    json: { tags: ["alpha", "extra", "pet"] }
  })
  yield* keep("add a reserved tag", {
    method: "POST",
    url: `/api/assets/${alpha.id}/tags`,
    json: { tags: ["missing"] }
  })
  yield* keep("add tags to a missing asset", {
    method: "POST",
    url: `/api/assets/${missingAssetId}/tags`,
    json: { tags: ["pet"] }
  })
  yield* keep("remove tags", {
    method: "DELETE",
    url: `/api/assets/${alpha.id}/tags`,
    json: { tags: ["extra", "never-there"] }
  })
  yield* keep("remove a reserved tag", {
    method: "DELETE",
    url: `/api/assets/${alpha.id}/tags`,
    json: { tags: ["missing"] }
  })
  yield* keep("remove tags from a missing asset", {
    method: "DELETE",
    url: `/api/assets/${missingAssetId}/tags`,
    json: { tags: ["pet"] }
  })

  // Listing, sorting, filtering, offset and cursor pagination, and query refusals.
  const namePage1 = yield* keep("list fixture assets by name asc, page 1", {
    method: "GET",
    url: "/api/assets?tags_all=fixture&sort=name&order=asc&limit=2"
  })
  const nameCursor = yield* requireCursor("list fixture assets by name asc, page 1", namePage1)
  yield* keep("list fixture assets by name asc, page 2", {
    method: "GET",
    url: `/api/assets?tags_all=fixture&sort=name&order=asc&limit=2&after=${encodeURIComponent(nameCursor)}`
  })

  const createdPage1 = yield* keep("list fixture assets by created_at desc, page 1", {
    method: "GET",
    url: "/api/assets?tags_all=fixture&sort=created_at&order=desc&limit=2"
  })
  const createdCursor = yield* requireCursor("list fixture assets by created_at desc, page 1", createdPage1)
  yield* keep("list fixture assets by created_at desc, page 2", {
    method: "GET",
    url: `/api/assets?tags_all=fixture&sort=created_at&order=desc&limit=2&after=${encodeURIComponent(createdCursor)}`
  })

  yield* keep("list fixture assets by offset", {
    method: "GET",
    url: "/api/assets?tags_all=fixture&sort=name&order=asc&limit=2&offset=1"
  })
  yield* keep("list assets with tags_any and tags_none", {
    method: "GET",
    url: "/api/assets?tags_all=fixture&tags_any=alpha,beta&tags_none=beta&sort=name&order=asc"
  })
  yield* keep("list assets by name_contains", {
    method: "GET",
    url: "/api/assets?tags_all=fixture&name_contains=gamma"
  })
  yield* keep("list assets by size asc", {
    method: "GET",
    url: "/api/assets?tags_all=fixture&tags_any=alpha,beta,gamma&sort=size&order=asc"
  })
  yield* keep("list assets with conflicting tags", {
    method: "GET",
    url: "/api/assets?tags_all=input&tags_none=input"
  })
  yield* keep("list assets with an invalid cursor", {
    method: "GET",
    url: "/api/assets?after=not-a-cursor"
  })
  yield* keep("list assets with a cursor in the wrong order", {
    method: "GET",
    url: `/api/assets?tags_all=fixture&sort=name&order=desc&after=${encodeURIComponent(nameCursor)}`
  })
  yield* keep("list assets with both offset and after", {
    method: "GET",
    url: `/api/assets?offset=1&after=${encodeURIComponent(nameCursor)}`
  })
  yield* keep("list assets with metadata_filter", {
    method: "GET",
    url: "/api/assets?metadata_filter=%7B%7D"
  })

  // Tag listing and refinement.
  yield* keep("list tags", { method: "GET", url: "/api/tags" })
  yield* keep("list tags by prefix and name_asc", {
    method: "GET",
    url: "/api/tags?prefix=f&order=name_asc&include_zero=false"
  })
  yield* keep("list tags with an invalid order", { method: "GET", url: "/api/tags?order=bogus" })
  yield* keep("refine tags for fixture assets", {
    method: "GET",
    url: "/api/assets/tags/refine?tags_all=fixture"
  })
  yield* keep("refine tags with name_contains and limit", {
    method: "GET",
    url: "/api/assets/tags/refine?tags_all=fixture&name_contains=alpha&limit=2"
  })
  yield* keep("refine tags with conflicting tags", {
    method: "GET",
    url: "/api/assets/tags/refine?tags_all=input&tags_none=input"
  })

  // Upload refusals.
  yield* keep("upload an empty file", {
    method: "POST",
    url: "/api/assets",
    form: {
      file: { name: "empty.png", bytes: emptyPng, contentType: "image/png" },
      tags: '["input"]'
    }
  })
  yield* keep("upload with a wrong hash", {
    method: "POST",
    url: "/api/assets",
    form: {
      file: { name: "alpha.png", bytes: alphaPng, contentType: "image/png" },
      tags: '["input"]',
      hash: wrongAssetHash
    }
  })
  yield* keep("upload with an invalid hash", {
    method: "POST",
    url: "/api/assets",
    form: {
      file: { name: "alpha.png", bytes: alphaPng, contentType: "image/png" },
      tags: '["input"]',
      hash: "sha256:1234"
    }
  })
  yield* keep("upload without a root tag", {
    method: "POST",
    url: "/api/assets",
    form: {
      file: { name: "orphan.bin", bytes: orphanBin, contentType: "application/octet-stream" },
      tags: '["pet"]'
    }
  })

  // Deletion and subsequent 404.
  yield* keep("delete an asset", { method: "DELETE", url: `/api/assets/${linked.id}` })
  yield* keep("delete a missing asset", { method: "DELETE", url: `/api/assets/${linked.id}` })

  // Normalize UUIDs, ISO timestamps, and cursors in chronological order.
  const normalizer = makeNormalizer()
  const normalizedPre = Array.map(preExchanges, (exchange) => normalizer.normalizeExchange(exchange))
  const normalizedTranscripts = Array.map(transcripts, (transcript) => normalizer.normalizeTranscript(transcript))
  const normalizedPost = Array.map(postExchanges, (exchange) => normalizer.normalizeExchange(exchange))
  const allExchanges = [...normalizedPre, ...normalizedPost]

  const dir = path.join(yield* path.fromFileUrl(root), `${system.comfyui_version}-assets`)
  yield* fs.remove(dir, { recursive: true, force: true })
  yield* fs.makeDirectory(path.join(dir, "transcripts"), { recursive: true })
  yield* fs.makeDirectory(path.join(dir, "images"), { recursive: true })
  const writeJson = (file: string, value: unknown) =>
    Effect.flatMap(encodePretty(value), (text) => fs.writeFileString(path.join(dir, file), `${text}\n`))

  const manifest: AssetsManifest = {
    comfyui: system.comfyui_version,
    flags: ["--enable-assets", "--enable-asset-hashing"],
    packages: Rec.fromEntries(Array.map(system.comfy_package_versions, (p) => [p.name, p.installed] as const)),
    scenarios: Array.map(normalizedTranscripts, (transcript) => transcript.scenario),
    normalized: assetsNormalization
  }
  yield* writeJson("manifest.json", manifest)
  yield* writeJson("system_stats.json", normalizeStats(stats))
  yield* writeJson("http.json", allExchanges)
  yield* Effect.forEach(
    normalizedTranscripts,
    (transcript) => writeJson(`transcripts/${transcript.scenario}.json`, transcript),
    { discard: true }
  )

  // Save the deterministic uploaded files so conformance tests replay exact bytes.
  const files: ReadonlyArray<readonly [string, Uint8Array]> = [
    [savedImage, saved.bytes],
    ["alpha.png", alphaPng],
    ["beta.svg", betaSvg],
    ["gamma.bin", gammaBin],
    ["orphan.bin", orphanBin]
  ]
  yield* Effect.forEach(files, ([name, bytes]) => fs.writeFile(path.join(dir, "images", name), bytes), {
    discard: true
  })

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  yield* spawner.exitCode(
    ChildProcess.make("bun", ["x", "oxfmt", dir], { stdout: "inherit", stderr: "inherit", forceKillAfter: "5 seconds" })
  )

  yield* Effect.logInfo(
    `Recorded ComfyUI ${system.comfyui_version} (assets) into ${dir}: ${normalizedTranscripts.length} scenarios, ${allExchanges.length} exchanges`
  )
  return dir
})
