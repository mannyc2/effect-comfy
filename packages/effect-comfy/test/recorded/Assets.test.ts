/**
 * The library and `FakeComfy` against a real ComfyUI started with
 * `--enable-assets --enable-asset-hashing` (`Recording.ts`, `docs/fixtures.md`):
 *
 * - Decoding: every recorded Assets API response, feature flag, history/job
 *   output `AssetId`, and WebSocket `executed` output `AssetId` decodes, and
 *   `__snapshots__/unread-<version>.txt` lists any key the client leaves unread.
 * - Errors: every recorded 4xx refusal and 404 reaches callers as the exact
 *   typed error (`AssetNotFound`, `AssetBlobNotFound`, `AssetRefused`) through
 *   `ComfyClient`, after checking that the client asked the same route.
 * - Fake conformance: replays the recorded scenarios and exchanges against
 *   `FakeComfy.layerWith({ assets: true, assetHashing: true })`, checking
 *   status, body form, error code, and transcript signatures against
 *   `__snapshots__/fake-<version>.txt` and a strict `known` list.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  DateTime,
  Effect,
  Layer,
  MutableHashMap,
  Option,
  Order,
  Predicate,
  Record,
  Result,
  Schema,
  String
} from "effect"
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http"
import {
  AssetHash,
  AssetId,
  assetFile,
  filesOf,
  imagesOf,
  PromptId,
  RunEvent,
  SystemStats
} from "../../src/ComfySchema.ts"
import { type ComfyClient, ComfyConnection, ComfyError } from "../../src/index.ts"
import { RawServerFeatures } from "../../src/internal/serverFeatures.ts"
import * as Wire from "../../src/internal/wire.ts"
import { fakeComfyNodeWith } from "../FakeComfyNode.ts"
import * as Recording from "./Recording.ts"
import {
  bodyOf,
  callAgainst,
  decode,
  exchange,
  firstQueued,
  follow,
  formOf,
  jsonBody,
  promptId,
  type Read,
  runOnFake,
  same,
  savedImage,
  scenarioLines,
  unread
} from "./replay.ts"

const missingAssetId = AssetId.make("00000000-0000-4000-b000-000000000099")
const missingAssetHash = AssetHash.make(`blake3:${String.repeat("0", 64)}`)
const wrongAssetHash = AssetHash.make(`blake3:${String.repeat("f", 64)}`)

const assertRefused = (error: unknown, expectedCode: string, label: string) => {
  assert.instanceOf(error, ComfyError.AssetRefused, label)
  assert.strictEqual(error.code, expectedCode, label)
  assert.isAbove(error.reason?.length ?? 0, 0, `${label}: empty reason`)
}

const pageNames = (value: unknown) =>
  Effect.map(decode(Wire.RawAssetsPage, value), (raw) => ({
    names: Array.map(raw.assets, (a) => a.name),
    total: raw.total,
    hasMore: raw.has_more
  }))

// -----------------------------------------------------------------------------
// Unread-key inspection (same convention as `Recorded.test.ts`)
// -----------------------------------------------------------------------------

interface Reader extends Read {
  readonly matches: (method: string, path: string, status: number) => boolean
  readonly label: string
}

const isAssetIdPath = (path: string) =>
  /^\/api\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(path)
const isAssetTagsPath = (path: string) =>
  /^\/api\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/tags$/.test(path)

const readers: ReadonlyArray<Reader> = [
  {
    matches: (m, p, s) => m === "GET" && p === "/system_stats" && s === 200,
    label: "GET /system_stats",
    schema: SystemStats,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "GET" && p === "/features" && s === 200,
    label: "GET /features",
    schema: RawServerFeatures,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "POST" && p === "/prompt" && s === 200,
    label: "POST /prompt",
    schema: Wire.PromptAccepted,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "GET" && String.startsWith(p, "/history/") && s === 200,
    label: "GET /history",
    schema: Wire.RawHistory,
    keyed: true
  },
  {
    matches: (m, p, s) => m === "GET" && String.startsWith(p, "/api/jobs/") && s === 200,
    label: "GET /api/jobs/",
    schema: Wire.RawJobDetailResponse,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "GET" && p === "/api/jobs" && s === 200,
    label: "GET /api/jobs",
    schema: Wire.RawJobsListResponse,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "POST" && p === "/upload/image" && s === 200,
    label: "POST /upload/image",
    schema: Wire.Uploaded,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "GET" && p === "/api/assets" && s === 200,
    label: "GET /api/assets",
    schema: Wire.RawAssetsPage,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "POST" && p === "/api/assets" && (s === 200 || s === 201),
    label: "POST /api/assets",
    schema: Wire.RawCreatedAsset,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "POST" && p === "/api/assets/from-hash" && s === 201,
    label: "POST /api/assets/from-hash",
    schema: Wire.RawCreatedAsset,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "GET" && isAssetIdPath(p) && s === 200,
    label: "GET /api/assets/{id}",
    schema: Wire.RawAsset,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "PUT" && isAssetIdPath(p) && s === 200,
    label: "PUT /api/assets/{id}",
    schema: Wire.RawAsset,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "POST" && isAssetTagsPath(p) && s === 200,
    label: "POST /api/assets/{id}/tags",
    schema: Wire.RawTagsAdded,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "DELETE" && isAssetTagsPath(p) && s === 200,
    label: "DELETE /api/assets/{id}/tags",
    schema: Wire.RawTagsRemoved,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "GET" && p === "/api/tags" && s === 200,
    label: "GET /api/tags",
    schema: Wire.RawAssetTagsPage,
    keyed: false
  },
  {
    matches: (m, p, s) => m === "GET" && p === "/api/assets/tags/refine" && s === 200,
    label: "GET /api/assets/tags/refine",
    schema: Wire.RawTagHistogram,
    keyed: false
  }
]

// -----------------------------------------------------------------------------
// The client against a recorded answer
// -----------------------------------------------------------------------------

const against = <A, E>(name: string, call: (comfy: ComfyClient.ComfyClient["Service"]) => Effect.Effect<A, E>) =>
  Effect.flatMap(Recording.AssetsRecording, (recording) => callAgainst(recording, name, call))

const assetIdFromUrl = (ex: Recording.Exchange): AssetId => {
  const match = /\/api\/assets\/([0-9a-f-]{36})/.exec(ex.request.url)
  return match?.[1] !== undefined ? AssetId.make(match[1]) : assert.fail(`no asset id in ${ex.request.url}`)
}

const hashFromUrl = (ex: Recording.Exchange): AssetHash => {
  const match = /\/api\/assets\/hash\/([^?]+)/.exec(ex.request.url)
  return match?.[1] !== undefined ? AssetHash.make(match[1]) : assert.fail(`no hash in ${ex.request.url}`)
}

// -----------------------------------------------------------------------------
// FakeComfy conformance helpers
// -----------------------------------------------------------------------------

const FormField = Schema.Union([
  Schema.String,
  Schema.Struct({ file: Schema.String, bytes: Schema.Int, contentType: Schema.optional(Schema.String) })
])
const decodeForm = Schema.decodeUnknownEffect(Schema.Record(Schema.String, FormField))
const decodeErrorCode = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.Struct({ code: Schema.String }) }))
const decodeIdField = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }))
const decodeNextCursor = Schema.decodeUnknownOption(Schema.Struct({ next_cursor: Schema.String }))
// The form of a body, and of a refusal its code too.
const refusalFormOf = (body: Recording.Body): string =>
  Option.match(Recording.Body.guards.Json(body) ? decodeErrorCode(body.value) : Option.none(), {
    onNone: () => formOf(body),
    onSome: ({ error }) => `json error(${error.code})`
  })

const substituteString = (
  text: string,
  ids: MutableHashMap.MutableHashMap<string, string>,
  cursors: MutableHashMap.MutableHashMap<string, string>
): string => {
  const withIds = Array.reduce(MutableHashMap.keys(ids), text, (acc, recorded) =>
    Option.match(MutableHashMap.get(ids, recorded), {
      onNone: () => acc,
      onSome: (live) => String.replaceAll(acc, recorded, live)
    })
  )
  return Array.reduce(MutableHashMap.keys(cursors), withIds, (acc, recorded) =>
    Option.match(MutableHashMap.get(cursors, recorded), {
      onNone: () => acc,
      onSome: (live) => String.replaceAll(acc, recorded, live)
    })
  )
}

const substituteValue = (
  value: unknown,
  ids: MutableHashMap.MutableHashMap<string, string>,
  cursors: MutableHashMap.MutableHashMap<string, string>
): unknown => {
  if (Predicate.isString(value)) {
    return substituteString(value, ids, cursors)
  }
  if (Array.isArray(value)) {
    return Array.map(value, (item) => substituteValue(item, ids, cursors))
  }
  if (Predicate.isObject(value)) {
    return Record.map(value, (item) => substituteValue(item, ids, cursors))
  }
  return value
}

const buildReplayRequest = Effect.fnUntraced(function* (
  ex: Recording.Exchange,
  base: URL,
  ids: MutableHashMap.MutableHashMap<string, string>,
  cursors: MutableHashMap.MutableHashMap<string, string>
) {
  const recording = yield* Recording.AssetsRecording
  const url = substituteString(ex.request.url, ids, cursors)
  const plain = HttpClientRequest.make(ex.request.method)(new URL(url, base))
  const body = ex.request.body
  if (body === undefined || !Recording.Body.guards.Json(body)) {
    return plain
  }
  const substituted = substituteValue(body.value, ids, cursors)
  const isForm =
    ex.request.method === "POST" && (String.startsWith(ex.request.url, "/upload/") || ex.request.url === "/api/assets")
  if (!isForm) {
    return HttpClientRequest.bodyJsonUnsafe(plain, substituted)
  }
  const form = yield* Effect.orDie(decodeForm(substituted))
  const entries = yield* Effect.forEach(
    Record.toEntries(form),
    ([key, field]): Effect.Effect<readonly [string, string | File]> =>
      Predicate.isString(field)
        ? Effect.succeed([key, field] as const)
        : Effect.map(
            field.bytes === 0 ? Effect.succeed(new Uint8Array(0)) : Effect.orDie(recording.image(field.file)),
            (bytes) =>
              [
                key,
                new File(
                  [bytes.slice()],
                  field.file,
                  field.contentType === undefined ? {} : { type: field.contentType }
                )
              ] as const
          )
  )
  return HttpClientRequest.setBody(plain, HttpBody.formDataRecord(Record.fromEntries(entries)))
})

// Runs the scenario's first prompt on the fake, under the ids it had.
const runScenario = Effect.fnUntraced(function* (transcript: Recording.Transcript, base: URL) {
  const { clientId, scenario } = transcript
  const body = firstQueued(transcript)
  const id = Predicate.isString(body.prompt_id) ? body.prompt_id : promptId(1)
  return scenarioLines(transcript, yield* runOnFake(base, { scenario, clientId, promptId: id, body }))
})

/**
 * Where `FakeComfy` knowingly answers otherwise than ComfyUI 0.48.0 with
 * `--enable-assets --enable-asset-hashing`. Any unlisted difference fails the
 * test, and any listed difference that disappears also fails so the list only
 * shrinks.
 */
const knownAssetsDiffs: Readonly<Record<string, string>> = {
  "a saved image": "the fake's prompts save `ComfyUI_00001_.png`, whatever their filename prefix",
  success: "the fake announces 0.46 feature_flags and sends a preview while a prompt runs; ComfyUI on CPU sent none",
  cached: "the fake announces the feature flags of ComfyUI 0.46; 0.48 has two more"
}

// -----------------------------------------------------------------------------
// Recorded Assets test suites
// -----------------------------------------------------------------------------

for (const version of Recording.recordedAssets) {
  layer(Recording.assetsLayer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version}`, (it) => {
    it.effect("lists the keys ComfyUI sends that the client does not read", ({ expect }) =>
      Effect.gen(function* () {
        const recording = yield* Recording.AssetsRecording
        const transcripts = yield* Effect.forEach(recording.manifest.scenarios, (scenario) =>
          recording.transcript(scenario)
        )
        const answers = [
          ["GET", "/system_stats", 200, recording.systemStats] as const,
          ...Array.filterMap(
            [...recording.http, ...Array.flatMap(transcripts, (transcript) => transcript.exchanges)],
            (ex) =>
              Recording.Body.guards.Json(ex.response.body)
                ? Result.succeed([
                    ex.request.method,
                    Array.headNonEmpty(String.split(ex.request.url, "?")),
                    ex.response.status,
                    ex.response.body.value
                  ] as const)
                : Result.failVoid
          )
        ]
        const lines = Array.sort(
          Array.dedupe(
            Array.flatMap(answers, ([method, path, status, value]) =>
              Option.match(
                Array.findFirst(readers, (reader) => reader.matches(method, path, status)),
                {
                  onNone: () => [],
                  onSome: (reader) => Array.map(unread(reader, value), (key) => `${reader.label}: ${key}`)
                }
              )
            )
          ),
          Order.String
        )
        const report = Array.join(
          [`ComfyUI ${version}: ${lines.length} keys the client does not read`, "", ...lines, ""],
          "\n"
        )
        yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/unread-${version}.txt`))
      })
    )

    it.effect("system_stats and features decode with assets enabled", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.AssetsRecording
        const stats = yield* decode(SystemStats, recording.systemStats)
        assert.strictEqual(stats.system.comfyui_version, recording.manifest.comfyui)
        const rawSystem = yield* decode(
          Schema.Struct({ system: Schema.Struct({ argv: Schema.Array(Schema.String) }) }),
          recording.systemStats
        )
        assert.isTrue(Array.contains(rawSystem.system.argv, "--enable-assets"))
        assert.isTrue(Array.contains(rawSystem.system.argv, "--enable-asset-hashing"))
        const features = yield* decode(RawServerFeatures, jsonBody(exchange(recording.http, "features")))
        assert.strictEqual(features.assets, true)
      })
    )

    it.effect("success and cached transcripts carry real AssetIds on outputs", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.AssetsRecording
        for (const [scenario, id] of [
          ["success", promptId(1)],
          ["cached", promptId(2)]
        ] as const) {
          const steps = yield* follow(recording, scenario, id)
          const events = Array.getSuccesses(steps)
          const last = Option.getOrElse(Array.last(events), () => assert.fail(`${scenario}: no steps`))
          assert(RunEvent.guards.Succeeded(last), `${scenario}: last step is not Succeeded`)
          const images = imagesOf(last.outputs)
          assert.strictEqual(images.length, 2, scenario)
          assert.deepStrictEqual(filesOf(last.outputs), images, scenario)
          for (const image of images) {
            assert.isDefined(image.id, `${scenario}: ${image.filename} missing AssetId`)
            assert.isTrue(Schema.is(AssetId)(image.id), `${scenario}: ${image.filename} invalid AssetId`)
          }
        }
      })
    )

    it.effect("history and jobs decode with real AssetIds on outputs and previewOutput", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.AssetsRecording
        const historyRaw = yield* decode(
          Wire.RawHistory,
          jsonBody(exchange(recording.http, "history of the success prompt"))
        )
        const history = Option.getOrElse(Wire.historyEntry(historyRaw, promptId(1)), () =>
          assert.fail("missing success history entry")
        )
        const historyImages = imagesOf(history.outputs)
        assert.strictEqual(historyImages.length, 2)
        assert.isTrue(Array.every(historyImages, (image) => image.id !== undefined))

        const page = Wire.toJobsPage(
          yield* decode(Wire.RawJobsListResponse, jsonBody(exchange(recording.http, "jobs"))),
          true
        )
        assert.strictEqual(page.jobs.length, 2)
        for (const job of page.jobs) {
          assert.isDefined(job.previewOutput?.id)
          assert.strictEqual(job.previewOutput?.filename, savedImage)
        }

        const successJob = Wire.toJobDetail(
          yield* decode(Wire.RawJobDetailResponse, jsonBody(exchange(recording.http, "the success job"))),
          true
        )
        const cachedJob = Wire.toJobDetail(
          yield* decode(Wire.RawJobDetailResponse, jsonBody(exchange(recording.http, "the cached job"))),
          true
        )
        assert.isDefined(successJob.previewOutput?.id)
        assert.isDefined(cachedJob.previewOutput?.id)
        // Cached rerun mints its own distinct asset record pointing to the existing file.
        assert.notStrictEqual(successJob.previewOutput?.id, cachedJob.previewOutput?.id)
        assert.isDefined(successJob.outputs)
        assert.isDefined(cachedJob.outputs)
        assert.isTrue(Array.every(imagesOf(successJob.outputs), (image) => image.id !== undefined))
        assert.isTrue(Array.every(imagesOf(cachedJob.outputs), (image) => image.id !== undefined))
      })
    )

    it.effect("every recorded Assets API response decodes with expected values", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.AssetsRecording

        const startup = Wire.toAssetsPage(
          yield* decode(Wire.RawAssetsPage, jsonBody(exchange(recording.http, "assets at startup")))
        )
        assert.strictEqual(startup.total, 1)
        assert.strictEqual(startup.assets[0]?.name, "example.png")
        assert.isDefined(startup.assets[0]?.hash)

        const outputs = Wire.toAssetsPage(
          yield* decode(Wire.RawAssetsPage, jsonBody(exchange(recording.http, "output assets")))
        )
        assert.strictEqual(outputs.total, 4)
        const firstOutput = Option.getOrElse(Array.head(outputs.assets), () => assert.fail("no output assets"))
        assert.strictEqual(firstOutput.promptId, PromptId.make(promptId(1)))
        assert.strictEqual(outputs.assets[2]?.promptId, PromptId.make(promptId(2)))
        assert.strictEqual(firstOutput.metadata?.["width"], 64)
        assert.strictEqual(firstOutput.metadata?.["height"], 64)
        assert.isTrue(Option.isSome(assetFile(firstOutput)))

        yield* decode(Wire.Uploaded, jsonBody(exchange(recording.http, "upload an image with assets")))

        const alpha = Wire.toCreatedAsset(
          yield* decode(Wire.RawCreatedAsset, jsonBody(exchange(recording.http, "upload a png asset")))
        )
        assert.strictEqual(alpha.createdNew, true)
        assert.strictEqual(alpha.name, "alpha.png")
        assert.strictEqual(DateTime.formatIso(alpha.createdAt), "2025-11-24T16:00:00.500Z")
        assert.deepStrictEqual(alpha.userMetadata, { score: 1, nested: { ok: true }, empty: null })
        assert.isTrue(Option.isSome(assetFile(alpha)))

        const beta = Wire.toCreatedAsset(
          yield* decode(
            Wire.RawCreatedAsset,
            jsonBody(exchange(recording.http, "upload an svg asset with a comma tag"))
          )
        )
        assert.isTrue(Array.contains(beta.tags, "a, b"))
        // ComfyUI serves SVG downloads as application/octet-stream so they never render inline.
        assert.strictEqual(
          exchange(recording.http, "get svg asset content").response.contentType,
          "application/octet-stream"
        )
        assert.strictEqual(exchange(recording.http, "get png asset content").response.contentType, "image/png")

        const gamma = Wire.toCreatedAsset(
          yield* decode(Wire.RawCreatedAsset, jsonBody(exchange(recording.http, "upload a binary asset with preview")))
        )
        assert.strictEqual(gamma.previewId, alpha.id)

        const dup = Wire.toCreatedAsset(
          yield* decode(
            Wire.RawCreatedAsset,
            jsonBody(exchange(recording.http, "upload duplicate bytes with matching hash"))
          )
        )
        assert.strictEqual(dup.hash, alpha.hash)
        assert.strictEqual(dup.createdNew, true)

        const linked = Wire.toCreatedAsset(
          yield* decode(Wire.RawCreatedAsset, jsonBody(exchange(recording.http, "create asset from hash")))
        )
        assert.strictEqual(linked.hash, alpha.hash)
        assert.deepStrictEqual(linked.userMetadata, { origin: "hash" })

        const fetched = Wire.toAsset(yield* decode(Wire.RawAsset, jsonBody(exchange(recording.http, "get an asset"))))
        assert.strictEqual(fetched.id, alpha.id)

        const updated = Wire.toAsset(
          yield* decode(Wire.RawAsset, jsonBody(exchange(recording.http, "update an asset")))
        )
        assert.strictEqual(updated.name, "alpha-renamed.png")
        assert.strictEqual(updated.previewId, beta.id)
        assert.deepStrictEqual(updated.userMetadata, { score: 2, list: [1, "x"], nil: null })

        const added = Wire.toTagsAdded(yield* decode(Wire.RawTagsAdded, jsonBody(exchange(recording.http, "add tags"))))
        assert.deepStrictEqual(added.added, ["extra", "pet"])
        assert.deepStrictEqual(added.alreadyPresent, ["alpha"])

        const removed = Wire.toTagsRemoved(
          yield* decode(Wire.RawTagsRemoved, jsonBody(exchange(recording.http, "remove tags")))
        )
        assert.deepStrictEqual(removed.removed, ["extra"])
        assert.deepStrictEqual(removed.notPresent, ["never-there"])
        assert.deepStrictEqual(removed.protected, [])

        // Cursor pagination (name asc & created_at desc) + offset + filters.
        const namePage1 = Wire.toAssetsPage(
          yield* decode(
            Wire.RawAssetsPage,
            jsonBody(exchange(recording.http, "list fixture assets by name asc, page 1"))
          )
        )
        const namePage2 = Wire.toAssetsPage(
          yield* decode(
            Wire.RawAssetsPage,
            jsonBody(exchange(recording.http, "list fixture assets by name asc, page 2"))
          )
        )
        assert.strictEqual(namePage1.total, 5)
        assert.strictEqual(namePage1.hasMore, true)
        assert.isDefined(namePage1.nextCursor)
        assert.deepStrictEqual(
          Array.map([...namePage1.assets, ...namePage2.assets], (a) => a.name),
          ["alpha-dup.png", "alpha-renamed.png", "beta.svg", "from-hash.png"]
        )

        const createdPage1 = Wire.toAssetsPage(
          yield* decode(
            Wire.RawAssetsPage,
            jsonBody(exchange(recording.http, "list fixture assets by created_at desc, page 1"))
          )
        )
        const createdPage2 = Wire.toAssetsPage(
          yield* decode(
            Wire.RawAssetsPage,
            jsonBody(exchange(recording.http, "list fixture assets by created_at desc, page 2"))
          )
        )
        assert.strictEqual(createdPage1.assets.length, 2)
        assert.strictEqual(createdPage2.assets.length, 2)
        assert.deepStrictEqual(
          Array.intersection(
            Array.map(createdPage1.assets, (a) => a.id),
            Array.map(createdPage2.assets, (a) => a.id)
          ),
          []
        )

        const byOffset = Wire.toAssetsPage(
          yield* decode(Wire.RawAssetsPage, jsonBody(exchange(recording.http, "list fixture assets by offset")))
        )
        assert.deepStrictEqual(
          Array.map(byOffset.assets, (a) => a.name),
          ["alpha-renamed.png", "beta.svg"]
        )

        const anyNone = Wire.toAssetsPage(
          yield* decode(
            Wire.RawAssetsPage,
            jsonBody(exchange(recording.http, "list assets with tags_any and tags_none"))
          )
        )
        assert.deepStrictEqual(
          Array.map(anyNone.assets, (a) => a.name),
          ["alpha-renamed.png"]
        )

        const byName = Wire.toAssetsPage(
          yield* decode(Wire.RawAssetsPage, jsonBody(exchange(recording.http, "list assets by name_contains")))
        )
        assert.deepStrictEqual(
          Array.map(byName.assets, (a) => a.name),
          ["gamma.bin"]
        )

        const bySize = Wire.toAssetsPage(
          yield* decode(Wire.RawAssetsPage, jsonBody(exchange(recording.http, "list assets by size asc")))
        )
        assert.deepStrictEqual(
          Array.map(bySize.assets, (a) => a.name),
          ["gamma.bin", "beta.svg", "alpha-renamed.png"]
        )

        const tags = Wire.toAssetTagsPage(
          yield* decode(Wire.RawAssetTagsPage, jsonBody(exchange(recording.http, "list tags")))
        )
        assert.isAbove(tags.total, 0)
        const prefixTags = Wire.toAssetTagsPage(
          yield* decode(Wire.RawAssetTagsPage, jsonBody(exchange(recording.http, "list tags by prefix and name_asc")))
        )
        assert.deepStrictEqual(
          Array.map(prefixTags.tags, (t) => t.name),
          ["fixture"]
        )

        const refined = Wire.toRefinedTags(
          yield* decode(Wire.RawTagHistogram, jsonBody(exchange(recording.http, "refine tags for fixture assets")))
        )
        assert.strictEqual(refined[0]?.name, "fixture")
        assert.strictEqual(refined[0]?.count, 5)
        const refinedLimited = Wire.toRefinedTags(
          yield* decode(
            Wire.RawTagHistogram,
            jsonBody(exchange(recording.http, "refine tags with name_contains and limit"))
          )
        )
        assert.strictEqual(refinedLimited.length, 2)
      })
    )
  })

  layer(Recording.assetsLayer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `ComfyUI ${version} errors`,
    (it) => {
      it.effect("maps every recorded 404 to AssetNotFound, AssetBlobNotFound, or HasAssetHash false", () =>
        Effect.gen(function* () {
          const recording = yield* Recording.AssetsRecording
          assert.deepStrictEqual(
            yield* Effect.flip(against("get a missing asset", (c) => c("GetAsset", { id: missingAssetId }))),
            new ComfyError.AssetNotFound({ id: missingAssetId })
          )
          assert.deepStrictEqual(
            yield* Effect.flip(
              against("get missing asset content", (c) => c("GetAssetContent", { id: missingAssetId }))
            ),
            new ComfyError.AssetNotFound({ id: missingAssetId })
          )
          assert.deepStrictEqual(
            yield* Effect.flip(
              against("update a missing asset", (c) => c("UpdateAsset", { id: missingAssetId, name: "nope.png" }))
            ),
            new ComfyError.AssetNotFound({ id: missingAssetId })
          )
          assert.deepStrictEqual(
            yield* Effect.flip(
              against("add tags to a missing asset", (c) => c("AddAssetTags", { id: missingAssetId, tags: ["pet"] }))
            ),
            new ComfyError.AssetNotFound({ id: missingAssetId })
          )
          assert.deepStrictEqual(
            yield* Effect.flip(
              against("remove tags from a missing asset", (c) =>
                c("RemoveAssetTags", { id: missingAssetId, tags: ["pet"] })
              )
            ),
            new ComfyError.AssetNotFound({ id: missingAssetId })
          )
          const deletedId = assetIdFromUrl(exchange(recording.http, "delete a missing asset"))
          assert.deepStrictEqual(
            yield* Effect.flip(against("delete a missing asset", (c) => c("DeleteAsset", { id: deletedId }))),
            new ComfyError.AssetNotFound({ id: deletedId })
          )
          assert.deepStrictEqual(
            yield* Effect.flip(
              against("create asset from missing hash", (c) =>
                c("CreateAssetFromHash", { hash: missingAssetHash, name: "missing.png", tags: ["input"] })
              )
            ),
            new ComfyError.AssetBlobNotFound({ hash: missingAssetHash })
          )
          const existingHash = hashFromUrl(exchange(recording.http, "hash exists"))
          assert.strictEqual(yield* against("hash exists", (c) => c("HasAssetHash", { hash: existingHash })), true)
          assert.strictEqual(
            yield* against("hash missing", (c) => c("HasAssetHash", { hash: missingAssetHash })),
            false
          )
        })
      )

      it.effect("maps missing preview_id 404 and every recorded 400 refusal to AssetRefused with ComfyUI's code", () =>
        Effect.gen(function* () {
          const recording = yield* Recording.AssetsRecording
          const alphaId = assetIdFromUrl(exchange(recording.http, "update an asset with a missing preview"))

          assertRefused(
            yield* Effect.flip(
              against("update an asset with a missing preview", (c) =>
                c("UpdateAsset", { id: alphaId, previewId: missingAssetId })
              )
            ),
            "ASSET_NOT_FOUND",
            "missing preview_id"
          )
          assertRefused(
            yield* Effect.flip(
              against("update an asset with itself as preview", (c) =>
                c("UpdateAsset", { id: alphaId, previewId: alphaId })
              )
            ),
            "INVALID_BODY",
            "self preview"
          )
          assertRefused(
            yield* Effect.flip(
              against("add a reserved tag", (c) => c("AddAssetTags", { id: alphaId, tags: ["missing"] }))
            ),
            "SYSTEM_TAG_FORBIDDEN",
            "add reserved tag"
          )
          assertRefused(
            yield* Effect.flip(
              against("remove a reserved tag", (c) => c("RemoveAssetTags", { id: alphaId, tags: ["missing"] }))
            ),
            "SYSTEM_TAG_FORBIDDEN",
            "remove reserved tag"
          )
          assertRefused(
            yield* Effect.flip(
              against("list assets with conflicting tags", (c) =>
                c("ListAssets", { tagsAll: ["input"], tagsNone: ["input"] })
              )
            ),
            "INVALID_TAG_FILTER",
            "list conflicting tags"
          )
          assertRefused(
            yield* Effect.flip(
              against("list assets with an invalid cursor", (c) => c("ListAssets", { after: "not-a-cursor" }))
            ),
            "INVALID_CURSOR",
            "invalid cursor"
          )
          assertRefused(
            yield* Effect.flip(
              against("list assets with a cursor in the wrong order", (c) =>
                c("ListAssets", { sortBy: "name", sortOrder: "desc", after: "x" })
              )
            ),
            "INVALID_CURSOR",
            "wrong order cursor"
          )
          assertRefused(
            yield* Effect.flip(
              against("list assets with both offset and after", (c) => c("ListAssets", { offset: 1, after: "x" }))
            ),
            "INVALID_CURSOR",
            "offset and after"
          )
          assertRefused(
            yield* Effect.flip(against("list tags with an invalid order", (c) => c("ListAssetTags", {}))),
            "INVALID_QUERY",
            "list tags invalid order"
          )
          assertRefused(
            yield* Effect.flip(
              against("refine tags with conflicting tags", (c) =>
                c("RefineAssetTags", { tagsAll: ["input"], tagsNone: ["input"] })
              )
            ),
            "INVALID_TAG_FILTER",
            "refine conflicting tags"
          )
          assertRefused(
            yield* Effect.flip(
              against("upload an empty file", (c) =>
                c("UploadAsset", { content: new Uint8Array(0), filename: "empty.png", tags: ["input"] })
              )
            ),
            "EMPTY_UPLOAD",
            "empty upload"
          )
          assertRefused(
            yield* Effect.flip(
              against("upload with a wrong hash", (c) =>
                c("UploadAsset", {
                  content: new Uint8Array([1]),
                  filename: "alpha.png",
                  tags: ["input"],
                  hash: wrongAssetHash
                })
              )
            ),
            "HASH_MISMATCH",
            "wrong hash"
          )
          assertRefused(
            yield* Effect.flip(
              against("upload without a root tag", (c) =>
                c("UploadAsset", { content: new Uint8Array([1]), filename: "orphan.bin", tags: ["pet"] })
              )
            ),
            "INVALID_BODY",
            "no root tag"
          )
          assertRefused(
            yield* Effect.flip(
              against("create asset from invalid hash", (c) =>
                c("CreateAssetFromHash", { hash: missingAssetHash, name: "bad.png", tags: ["input"] })
              )
            ),
            "INVALID_BODY",
            "from-hash invalid hash"
          )
        })
      )
    }
  )

  layer(
    Recording.assetsLayer(version).pipe(
      Layer.provideMerge(NodeServices.layer),
      Layer.merge(fakeComfyNodeWith({ assets: true, assetHashing: true }))
    )
  )(`FakeComfy against ComfyUI ${version}`, (it) => {
    it.effect(
      "answers every recorded assets request and scenario as ComfyUI did, or the report says how not",
      ({ expect }) =>
        Effect.gen(function* () {
          const recording = yield* Recording.AssetsRecording
          const { baseUrl: base } = yield* ComfyConnection.ComfyConnection
          const client = yield* HttpClient.HttpClient
          const idMap = MutableHashMap.empty<string, string>()
          const cursorMap = MutableHashMap.empty<string, string>()

          // Pre-scenario exchanges run before the prompts, matching the recording order.
          const preNames = new Set(["features", "assets at startup"])
          const pre = Array.filter(recording.http, (ex) => preNames.has(ex.name))
          const post = Array.filter(recording.http, (ex) => !preNames.has(ex.name))

          const liveBodies = MutableHashMap.empty<string, Recording.Body>()
          const liveContentTypes = MutableHashMap.empty<string, string>()

          const replayExchange = (ex: Recording.Exchange) =>
            Effect.gen(function* () {
              const req = yield* buildReplayRequest(ex, base, idMap, cursorMap)
              const response = yield* Effect.orDie(client.execute(req))
              const body = yield* bodyOf(response)
              MutableHashMap.set(liveBodies, ex.name, body)
              const contentType = response.headers["content-type"]
              if (contentType !== undefined) {
                MutableHashMap.set(liveContentTypes, ex.name, Array.headNonEmpty(String.split(contentType, ";")))
              }
              // Capture recorded -> live AssetId and next_cursor mappings so later requests target the live record.
              if (Recording.Body.guards.Json(ex.response.body) && Recording.Body.guards.Json(body)) {
                const recordedId = decodeIdField(ex.response.body.value)
                const liveId = decodeIdField(body.value)
                if (Option.isSome(recordedId) && Option.isSome(liveId)) {
                  MutableHashMap.set(idMap, recordedId.value.id, liveId.value.id)
                }
                const recordedCursor = decodeNextCursor(ex.response.body.value)
                const liveCursor = decodeNextCursor(body.value)
                if (Option.isSome(recordedCursor) && Option.isSome(liveCursor)) {
                  MutableHashMap.set(cursorMap, recordedCursor.value.next_cursor, liveCursor.value.next_cursor)
                }
              }
              const theirs = `${ex.response.status} ${refusalFormOf(ex.response.body)}`
              const ours = `${response.status} ${refusalFormOf(body)}`
              return theirs === ours
                ? ([true, `${ex.name}: same`] as const)
                : ([false, `${ex.name}: ComfyUI ${theirs}, fake ${ours}`] as const)
            })

          const preResults = yield* Effect.forEach(pre, (ex) => replayExchange(ex))
          const scenarios = yield* Effect.forEach(recording.manifest.scenarios, (scenario) =>
            Effect.flatMap(recording.transcript(scenario), (transcript) => runScenario(transcript, base))
          )
          const postResults = yield* Effect.forEach(post, (ex) => replayExchange(ex))
          const exchanges = [...preResults, ...postResults]
          const orderedHttp = [...pre, ...post]

          // Beyond status/body form/error code, check exact semantic parity on fixture-scoped asset queries.
          const liveJson = (name: string): unknown => {
            const found = Option.getOrElse(MutableHashMap.get(liveBodies, name), () =>
              assert.fail(`missing live body for ${name}`)
            )
            return Recording.Body.guards.Json(found) ? found.value : assert.fail(`live body for ${name} is not JSON`)
          }
          for (const name of [
            "list fixture assets by name asc, page 1",
            "list fixture assets by name asc, page 2",
            "list fixture assets by created_at desc, page 1",
            "list fixture assets by created_at desc, page 2",
            "list fixture assets by offset",
            "list assets with tags_any and tags_none",
            "list assets by name_contains",
            "list assets by size asc"
          ]) {
            assert.deepStrictEqual(
              yield* pageNames(liveJson(name)),
              yield* pageNames(jsonBody(exchange(recording.http, name))),
              name
            )
          }
          for (const name of [
            "add tags",
            "remove tags",
            "refine tags for fixture assets",
            "refine tags with name_contains and limit"
          ]) {
            assert.deepStrictEqual(liveJson(name), jsonBody(exchange(recording.http, name)), name)
          }
          assert.strictEqual(
            Option.getOrUndefined(MutableHashMap.get(liveContentTypes, "get svg asset content")),
            exchange(recording.http, "get svg asset content").response.contentType,
            "svg content-type"
          )
          assert.strictEqual(
            Option.getOrUndefined(MutableHashMap.get(liveContentTypes, "get png asset content")),
            exchange(recording.http, "get png asset content").response.contentType,
            "png content-type"
          )

          const report = Array.join(
            [
              `ComfyUI ${version}`,
              `requests: ${same(exchanges)}`,
              `scenarios: ${same(scenarios)}`,
              "",
              "== requests",
              ...Array.map(exchanges, ([, line]) => line),
              "",
              "== scenarios",
              ...Array.flatMap(scenarios, ([, lines]) => lines),
              ""
            ],
            "\n"
          )
          assert.strictEqual(exchanges.length, recording.http.length)
          yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/fake-${version}.txt`))

          const differing = [
            ...Array.filterMap(Array.zip(orderedHttp, exchanges), ([ex, [alike]]) =>
              alike ? Result.failVoid : Result.succeed(ex.name)
            ),
            ...Array.filterMap(Array.zip(recording.manifest.scenarios, scenarios), ([scenario, [alike]]) =>
              alike ? Result.failVoid : Result.succeed(scenario)
            )
          ]
          assert.deepStrictEqual(
            Array.filter(differing, (name) => !Record.has(knownAssetsDiffs, name)),
            [],
            "the fake answers these otherwise than ComfyUI, and `knownAssetsDiffs` does not say why"
          )
          const asked = [...Array.map(orderedHttp, (ex) => ex.name), ...recording.manifest.scenarios]
          assert.deepStrictEqual(
            Array.filter(
              Record.keys(knownAssetsDiffs),
              (name) => Array.contains(asked, name) && !Array.contains(differing, name)
            ),
            [],
            "the fake now answers these as ComfyUI does: delete them from `knownAssetsDiffs`"
          )
        }),
      { timeout: 60_000 }
    )
  })
}
