/** What the client makes of the Assets API's answers: those of a real ComfyUI, and odd ones. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Context, DateTime, Effect, Layer, MutableRef, Option, Record, Redacted, Schema, String } from "effect"
import { HttpClient, type HttpClientRequest, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import * as Assets from "../../src/internal/assets.ts"
import * as ComfyHttp from "../../src/internal/http.ts"

const id = ComfySchema.AssetId.make("84c24929-5d37-44aa-91d0-f986172380e5")
const hash = ComfySchema.AssetHash.make(`blake3:${String.repeat("0", 64)}`)

const HttpLayer = (answer: (request: HttpClientRequest.HttpClientRequest) => Response) =>
  Layer.merge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => Effect.succeed(HttpClientResponse.fromWeb(request, answer(request))))
    ),
    Socket.layerWebSocketConstructorGlobal
  )

/** A client of a server that answers every request with `answer`. */
const answering = (answer: (request: HttpClientRequest.HttpClientRequest) => Response) =>
  Effect.map(
    Layer.build(ComfyClient.layer({ baseUrl: new URL("http://comfy.test") }).pipe(Layer.provide(HttpLayer(answer)))),
    (context) => Context.get(context, ComfyClient.ComfyClient)
  )

const refusing = (status: number, code: string, message = "why") =>
  Response.json({ error: { code, message, details: {} } }, { status })

// What a `HEAD` gets: a status, and no word of why.
const unavailable = () => new Response(null, { status: 503 })

const statusOf = (error: unknown) => (Schema.is(ComfyError.ComfyRequestError)(error) ? error.status : error)

// ComfyUI 0.48.0's own answers, from a clean one started with
// `--enable-assets --enable-asset-hashing`: a run's image, and an upload that
// was tagged, read and described since.
const runImage = {
  id: "84c24929-5d37-44aa-91d0-f986172380e5",
  name: "shot_00001_.png",
  hash: "blake3:a616434cc5d0e9e669a328b8933265a20e79b82e202a38ff4affd832806a5a09",
  loader_path: "shot_00001_.png",
  display_name: "shot_00001_.png",
  is_immutable: false,
  size: 294,
  mime_type: "image/png",
  tags: ["output"],
  preview_url: "/api/view?type=output&filename=shot_00001_.png",
  user_metadata: {},
  metadata: {
    filename: "shot_00001_.png",
    content_length: 294,
    format: "png",
    file_path: "/run/comfyui/output/shot_00001_.png",
    content_type: "image/png",
    kind: "image",
    width: 8,
    height: 8
  },
  job_id: "ebb08e08-5077-4fd4-9fd0-5fb6e37003f5",
  prompt_id: "ebb08e08-5077-4fd4-9fd0-5fb6e37003f5",
  created_at: "2026-12-23T15:33:37.573422",
  updated_at: "2026-12-23T15:33:37.573425"
}
const uploaded = {
  id: "dbe498bc-6248-4836-a982-dd55eac10c17",
  name: "  ",
  hash: "blake3:bb04e91db68afc97164febcc840715b8a040b0f004ca972f26c9665d8ff20a25",
  loader_path: "bb04e91db68afc97164febcc840715b8a040b0f004ca972f26c9665d8ff20a25.png",
  display_name: "bb04e91db68afc97164febcc840715b8a040b0f004ca972f26c9665d8ff20a25.png",
  is_immutable: false,
  size: 5,
  mime_type: "image/png",
  tags: ["a, b", "pet", "pets, small", "small"],
  preview_url: "/api/view?type=input&filename=bb04e91db68afc97164febcc840715b8a040b0f004ca972f26c9665d8ff20a25.png",
  user_metadata: { c: null, d: [1, "x"] },
  created_at: "2026-12-23T15:30:56.711187",
  updated_at: "2026-12-23T15:30:58.322348",
  last_access_time: "2026-12-23T15:30:59.596851"
}
const nextCursor =
  "eyJzIjoibmFtZSIsInYiOiJYLlBORyIsImlkIjoiMjgxMWJiYTEtN2IzNy00ZjM5LTkyMzgtMTAxMTNhNTJiNDRlIiwibyI6ImFzYyJ9"

describe("Assets", () => {
  it.effect("reads what a real ComfyUI answers", () =>
    Effect.gen(function* () {
      const comfy = yield* answering(() =>
        Response.json({ assets: [runImage, uploaded], total: 29, has_more: true, next_cursor: nextCursor })
      )
      const page = yield* comfy("ListAssets", { limit: 2 })
      assert.deepStrictEqual([page.total, page.hasMore, page.nextCursor], [29, true, nextCursor])
      const [run, upload] = page.assets
      assert.deepStrictEqual(
        [run?.id, run?.promptId, run?.metadata?.["width"], run?.lastAccessedAt],
        [id, ComfySchema.PromptId.make("ebb08e08-5077-4fd4-9fd0-5fb6e37003f5"), 8, undefined]
      )
      // ComfyUI's times are UTC, and do not say so.
      assert.deepStrictEqual(
        Option.map(Option.fromUndefinedOr(run), (asset) => DateTime.formatIso(asset.createdAt)),
        Option.some("2026-12-23T15:33:37.573Z")
      )
      assert.deepStrictEqual([upload?.tags, upload?.userMetadata], [uploaded.tags, uploaded.user_metadata])
      assert.deepStrictEqual(
        Array.map(page.assets, (asset) => ComfySchema.assetFile(asset)),
        [
          Option.some({ filename: "shot_00001_.png", subfolder: "", type: "output" }),
          Option.some({ filename: uploaded.display_name, subfolder: "", type: "input" })
        ]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("sends each filter once, and leaves out the empty ones", () =>
    Effect.gen(function* () {
      const seen = MutableRef.make<ReadonlyArray<readonly [string, string]>>([])
      const comfy = yield* answering((request) => {
        MutableRef.set(
          seen,
          Array.map([...request.urlParams], ([name, value]) => [
            name,
            Redacted.isRedacted(value) ? Redacted.value(value) : value
          ])
        )
        return Response.json({ assets: [], total: 0, has_more: false })
      })
      yield* comfy("ListAssets", {
        tagsAll: ["input", "pet"],
        tagsAny: [],
        nameContains: "a&b",
        sortBy: "size",
        sortOrder: "asc",
        limit: 5
      })
      assert.deepStrictEqual(Record.fromEntries(MutableRef.get(seen)), {
        tags_all: "input,pet",
        name_contains: "a&b",
        sort: "size",
        order: "asc",
        limit: "5"
      })
    }).pipe(Effect.scoped)
  )

  it.effect("reads a 404 that is not the Assets API's as a failed request", () =>
    Effect.gen(function* () {
      // As a ComfyUI older than the Assets API answers.
      const comfy = yield* answering(() => new Response("404: Not Found", { status: 404 }))
      assert.deepStrictEqual(statusOf(yield* Effect.flip(comfy("GetAsset", { id }))), 404)
      assert.deepStrictEqual(statusOf(yield* Effect.flip(comfy("ListAssets", {}))), 404)
      assert.deepStrictEqual(statusOf(yield* Effect.flip(comfy("CreateAssetFromHash", { hash }))), 404)
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a server's own failure a failed request, but not a missing library", () =>
    Effect.gen(function* () {
      const broken = yield* answering(() => refusing(500, "INTERNAL", "Unexpected server error."))
      assert.deepStrictEqual(statusOf(yield* Effect.flip(broken("ListAssets", {}))), 500)
      const lacking = yield* answering(() => refusing(503, "DEPENDENCY_MISSING", "blake3 is not installed"))
      assert.deepStrictEqual(
        yield* Effect.flip(lacking("UploadAsset", { content: new Uint8Array([1]), filename: "a", tags: ["input"] })),
        new ComfyError.AssetRefused({ code: "DEPENDENCY_MISSING", reason: "blake3 is not installed" })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("asks another route why a hash could not be looked up", () =>
    Effect.gen(function* () {
      const off = yield* answering((request) =>
        request.method === "HEAD" ? unavailable() : refusing(503, "SERVICE_DISABLED")
      )
      assert.deepStrictEqual(
        yield* Effect.flip(off("HasAssetHash", { hash })),
        new ComfyError.AssetsDisabled({ feature: "assets" })
      )
      // The Assets API works, so the 503 stands.
      const busy = yield* answering((request) =>
        request.method === "HEAD" ? unavailable() : Response.json({ tags: [], total: 0, has_more: false })
      )
      assert.deepStrictEqual(statusOf(yield* Effect.flip(busy("HasAssetHash", { hash }))), 503)
    }).pipe(Effect.scoped)
  )

  it.effect("fails to read an asset of another shape", () =>
    Effect.gen(function* () {
      const comfy = yield* answering(() => Response.json({ id: "7" }))
      const error = yield* Effect.flip(comfy("GetAsset", { id }))
      assert.isTrue(Schema.is(ComfyError.ComfyRequestError)(error) && Schema.is(ComfyError.InvalidAnswer)(error.reason))
    }).pipe(Effect.scoped)
  )

  it.effect("leaves ComfyUI's words out of an error where error bodies are dropped", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        Assets.layer.pipe(
          Layer.provide(ComfyHttp.layer),
          Layer.provide(ComfyConnection.layer({ baseUrl: new URL("http://comfy.test") })),
          Layer.provide(HttpLayer(() => refusing(400, "INVALID_BODY", "unknown model category '/secret'")))
        )
      )
      const { list } = Context.get(context, Assets.Assets)
      const { KeepErrorBodies } = ComfyHttp
      assert.deepStrictEqual(
        [yield* Effect.flip(list({})), yield* Effect.flip(Effect.provideService(list({}), KeepErrorBodies, false))],
        [
          new ComfyError.AssetRefused({ code: "INVALID_BODY", reason: "unknown model category '/secret'" }),
          new ComfyError.AssetRefused({ code: "INVALID_BODY" })
        ]
      )
    }).pipe(Effect.scoped)
  )
})
