/** ComfyUI's Assets API, through a client of one ComfyUI. */
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, DateTime, Effect, Option, Queue, Stream, String } from "effect"
import { ComfyClient, ComfyConnection, ComfyError, ComfyEvents, ComfySchema, PromptState } from "../src/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import { blake3 } from "../src/testing/internal/blake3.ts"

const { AssetHash, AssetId } = ComfySchema

const bytesOf = (text: string) => new TextEncoder().encode(text)
const hashOf = (bytes: Uint8Array) => AssetHash.make(`blake3:${blake3(bytes)}`)

const cat = bytesOf("a cat")
const dog = bytesOf("a dog")
const nobody = AssetId.make("00000000-0000-4000-8000-000000000000")

const upload = (filename: string, tags: ReadonlyArray<string>, content = bytesOf(filename)) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("UploadAsset", { content, filename, tags }))

const names = (page: ComfySchema.AssetsPage) => Array.map(page.assets, (asset) => asset.name)

const refusal = (code: string, reason: string) => new ComfyError.AssetRefused({ code, reason })

const AssetsServer = FakeComfy.layerClientWith({ assets: true, assetHashing: true })

layer(AssetsServer, { buildPerTest: true })("Assets", (it) => {
  it.effect("uploads a file with its name, tags and metadata, and reads it back", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const userMetadata = { rating: 5, by: { name: 'Ada, "the" Countess' } }
      const { createdNew, ...asset } = yield* comfy("UploadAsset", {
        content: cat,
        filename: "cat.png",
        tags: ["input", "pets, small", "Pets"],
        name: "My cat",
        hash: hashOf(cat),
        userMetadata
      })
      assert.isTrue(createdNew)
      assert.deepStrictEqual(
        { ...asset, id: undefined, createdAt: undefined, updatedAt: undefined },
        {
          id: undefined,
          name: "My cat",
          hash: hashOf(cat),
          loaderPath: `${blake3(cat)}.png`,
          displayName: `${blake3(cat)}.png`,
          isImmutable: false,
          size: cat.length,
          mimeType: "image/png",
          // Sorted as Python sorts text, with the tag ComfyUI adds.
          tags: ["Pets", "input", "pets, small", "uploaded"],
          previewUrl: `/api/view?type=input&filename=${blake3(cat)}.png`,
          previewId: undefined,
          userMetadata,
          metadata: undefined,
          promptId: undefined,
          createdAt: undefined,
          updatedAt: undefined,
          lastAccessedAt: undefined
        }
      )
      assert.deepStrictEqual(yield* comfy("GetAsset", { id: asset.id }), asset)

      assert.deepStrictEqual(yield* comfy("GetAssetContent", { id: asset.id }), cat)
      const chunks = yield* Stream.runCollect(comfy("GetAssetContentStream", { id: asset.id }))
      assert.deepStrictEqual(Bytes.concat(chunks), cat)
      const read = yield* comfy("GetAsset", { id: asset.id })
      assert.isDefined(read.lastAccessedAt)
      assert.isTrue(DateTime.Equivalence(read.updatedAt, asset.updatedAt))
    })
  )

  it.effect("names a file a workflow can load", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const asset = yield* upload("cat.png", ["input"], FakeComfy.imageBytes)
      const image = Option.getOrThrow(ComfySchema.assetFile(asset))
      assert.deepStrictEqual(yield* comfy("GetImage", image), FakeComfy.imageBytes)
      const outputs = yield* ComfySchema.outputsOf(
        comfy("Run", {
          workflow: {
            "1": { class_type: "LoadImage", inputs: { image: ComfySchema.filePath(image) } },
            "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "copy" } }
          }
        })
      )
      assert.isNotEmpty(ComfySchema.imagesOf(outputs))
    })
  )

  it.effect("keeps the same bytes once, wherever they were first", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const first = yield* upload("cat.png", ["input"], cat)
      const second = yield* upload("again.jpg", ["output", "copy"], cat)
      assert.notStrictEqual(second.id, first.id)
      assert.strictEqual(second.name, "again.jpg")
      assert.deepStrictEqual(ComfySchema.assetFile(second), ComfySchema.assetFile(first))
      const { uploads } = yield* FakeComfy.Fake
      assert.lengthOf(yield* uploads, 1)
      // Without a file or a folder: the bytes are there.
      const { posts } = yield* FakeComfy.Fake
      const third = yield* comfy("CreateAssetFromHash", { hash: hashOf(cat), tags: ["linked"], name: "third" })
      assert.isTrue(third.createdNew)
      assert.deepStrictEqual([third.name, third.tags, third.hash], ["third", ["linked"], hashOf(cat)])
      assert.deepStrictEqual(ComfySchema.assetFile(third), ComfySchema.assetFile(first))
      assert.deepStrictEqual(yield* posts, [
        { path: "/api/assets/from-hash", body: { hash: hashOf(cat), tags: ["linked"], name: "third" } }
      ])
      const unnamed = yield* comfy("CreateAssetFromHash", { hash: hashOf(cat) })
      assert.strictEqual(unnamed.name, blake3(cat))
    })
  )

  it.effect("says when ComfyUI does not have a hash", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const hash = hashOf(cat)
      assert.isFalse(yield* comfy("HasAssetHash", { hash }))
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("CreateAssetFromHash", { hash })),
        new ComfyError.AssetBlobNotFound({ hash })
      )
      yield* upload("cat.png", ["input"], cat)
      assert.isTrue(yield* comfy("HasAssetHash", { hash }))
      assert.isFalse(yield* comfy("HasAssetHash", { hash: hashOf(dog) }))
    })
  )

  it.effect("finds a file by its hash after its asset is deleted, until the file goes", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { clearUploads } = yield* FakeComfy.Fake
      const asset = yield* upload("cat.png", ["input"], cat)
      yield* comfy("DeleteAsset", { id: asset.id })
      const gone = new ComfyError.AssetNotFound({ id: asset.id })
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetAsset", { id: asset.id })), gone)
      assert.deepStrictEqual(yield* Effect.flip(comfy("DeleteAsset", { id: asset.id })), gone)
      const back = yield* comfy("CreateAssetFromHash", { hash: hashOf(cat) })
      assert.deepStrictEqual(yield* comfy("GetAssetContent", { id: back.id }), cat)

      yield* clearUploads
      assert.isFalse(yield* comfy("HasAssetHash", { hash: hashOf(cat) }))
      const missing = yield* comfy("GetAsset", { id: back.id })
      assert.deepStrictEqual([missing.tags, missing.previewUrl], [["missing"], undefined])
      assert.deepStrictEqual(ComfySchema.assetFile(missing), Option.none())
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("GetAssetContent", { id: back.id })),
        new ComfyError.AssetFileMissing({ id: back.id })
      )
      assert.deepStrictEqual(
        yield* Effect.flip(Stream.runCollect(comfy("GetAssetContentStream", { id: back.id }))),
        new ComfyError.AssetFileMissing({ id: back.id })
      )
    })
  )

  it.effect("says which asset is not there, for each procedure that names one", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const id = nobody
      const errors = yield* Effect.all([
        Effect.flip(comfy("GetAsset", { id })),
        Effect.flip(comfy("GetAssetContent", { id })),
        Effect.flip(Stream.runCollect(comfy("GetAssetContentStream", { id }))),
        Effect.flip(comfy("UpdateAsset", { id, name: "x" })),
        Effect.flip(comfy("DeleteAsset", { id })),
        Effect.flip(comfy("AddAssetTags", { id, tags: ["x"] })),
        Effect.flip(comfy("RemoveAssetTags", { id, tags: ["x"] }))
      ])
      for (const error of errors) {
        assert.deepStrictEqual<unknown>(error, new ComfyError.AssetNotFound({ id }))
      }
    })
  )

  it.effect("lists assets by tag and name", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* upload("cat.png", ["input", "pet"])
      yield* upload("dog.png", ["input", "pet", "big"])
      yield* upload("100%_Cat.txt", ["output"])
      const list = (query: Parameters<typeof comfy<"ListAssets">>[1]) =>
        Effect.map(comfy("ListAssets", query), (page) => names(page))
      assert.deepStrictEqual(yield* list({}), ["100%_Cat.txt", "dog.png", "cat.png"])
      assert.deepStrictEqual(yield* list({ tagsAll: ["pet", "input"] }), ["dog.png", "cat.png"])
      assert.deepStrictEqual(yield* list({ tagsAll: ["pet", "big"] }), ["dog.png"])
      assert.deepStrictEqual(yield* list({ tagsAny: ["big", "output"] }), ["100%_Cat.txt", "dog.png"])
      assert.deepStrictEqual(yield* list({ tagsNone: ["big", "output"] }), ["cat.png"])
      assert.deepStrictEqual(yield* list({ tagsAll: [], tagsAny: ["pet"], tagsNone: ["big"] }), ["cat.png"])
      assert.deepStrictEqual(yield* list({ nameContains: "CAT" }), ["100%_Cat.txt", "cat.png"])
      assert.deepStrictEqual(yield* list({ nameContains: "%_" }), ["100%_Cat.txt"])
      assert.deepStrictEqual(yield* list({ tagsAll: ["Pet"] }), [])
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("ListAssets", { tagsAll: ["pet", "big"], tagsNone: ["big"] })),
        refusal(
          "INVALID_TAG_FILTER",
          "Query can never match: 'big' required by 'tags_all' but rejected by 'tags_none'."
        )
      )
    })
  )

  it.effect("sorts assets, and pages through them by cursor and by offset", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const made = yield* Effect.forEach(["b", "a", "ccc", "dd", "a"], (name) => upload(name, ["input"]))
      // Every page of `query`, as `next` asks for the one after a page.
      const pages = (query: Parameters<typeof comfy<"ListAssets">>[1], limit: number) =>
        Stream.runCollect(
          Stream.paginate(Option.none<string>(), (after) =>
            Effect.map(comfy("ListAssets", { ...query, limit, after: Option.getOrUndefined(after) }), (page) => [
              [page],
              page.nextCursor === undefined ? Option.none() : Option.some(Option.some(page.nextCursor))
            ])
          )
        )
      const newest = Array.map(Array.reverse(made), (asset) => asset.id)
      const byCreation = yield* pages({}, 2)
      assert.deepStrictEqual(
        Array.map(byCreation, (page) => [page.assets.length, page.total, page.hasMore]),
        [
          [2, 5, true],
          [2, 5, true],
          [1, 5, false]
        ]
      )
      assert.deepStrictEqual(
        Array.flatMap(byCreation, (page) => Array.map(page.assets, (asset) => asset.id)),
        newest
      )
      const inOrder = (query: Parameters<typeof comfy<"ListAssets">>[1]) =>
        Effect.map(pages(query, 2), (all) => Array.flatMap(all, (page) => names(page)))
      assert.deepStrictEqual(yield* inOrder({ sortBy: "name", sortOrder: "asc" }), ["a", "a", "b", "ccc", "dd"])
      assert.deepStrictEqual(
        yield* inOrder({ sortBy: "size", sortOrder: "desc" }).pipe(Effect.map((all) => Array.take(all, 2))),
        ["ccc", "dd"]
      )

      const second = yield* comfy("ListAssets", { limit: 2, offset: 3 })
      assert.deepStrictEqual(
        [Array.map(second.assets, (asset) => asset.id), second.hasMore],
        [Array.drop(newest, 3), false]
      )

      // The order assets were read in, those never read last.
      const { id } = Option.getOrThrow(Array.get(made, 2))
      yield* comfy("GetAssetContent", { id })
      const read = yield* comfy("ListAssets", { sortBy: "last_access_time", limit: 1 })
      assert.deepStrictEqual([names(read), read.hasMore, read.nextCursor], [["ccc"], true, undefined])
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("ListAssets", { sortBy: "last_access_time", after: byCreation[0]?.nextCursor })),
        refusal("INVALID_CURSOR", "cursor pagination is not supported for sort='last_access_time'")
      )
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("ListAssets", { sortOrder: "asc", after: byCreation[0]?.nextCursor })),
        refusal("INVALID_CURSOR", "cursor order 'desc' does not match request order 'asc'")
      )
      assert.instanceOf(yield* Effect.flip(comfy("ListAssets", { after: "nonsense" })), ComfyError.AssetRefused)
    })
  )

  it.effect("knows a file by the type its name has, or the one it is given", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const typeOf = (filename: string) => Effect.map(upload(filename, ["output"]), (asset) => asset.mimeType)
      assert.strictEqual(yield* typeOf("ink.safetensors"), "application/safetensors")
      assert.strictEqual(yield* typeOf("photos.tar.gz"), "application/x-tar")
      assert.strictEqual(yield* typeOf("README"), "application/octet-stream")
      const own = { content: dog, filename: "dog.txt", tags: ["output"], mimeType: "text/x-dog" }
      assert.strictEqual((yield* comfy("UploadAsset", own)).mimeType, "text/x-dog")
      // Bytes ComfyUI has are not looked at again.
      assert.isUndefined((yield* upload("dog.png", ["output"], dog)).mimeType)
    })
  )

  it.effect("updates what it is given, and nothing else", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { id, updatedAt } = yield* comfy("UploadAsset", {
        content: cat,
        filename: "cat.txt",
        tags: ["input"],
        userMetadata: { a: 1, b: 2 }
      })
      const cover = yield* upload("cover.png", ["input"])
      const renamed = yield* comfy("UpdateAsset", { id, name: "renamed.txt" })
      assert.deepStrictEqual([renamed.name, renamed.userMetadata], ["renamed.txt", { a: 1, b: 2 }])
      assert.isTrue(DateTime.isGreaterThanOrEqualTo(renamed.updatedAt, updatedAt))
      const described = yield* comfy("UpdateAsset", { id, userMetadata: { c: null } })
      assert.deepStrictEqual([described.name, described.userMetadata], ["renamed.txt", { c: null }])
      const covered = yield* comfy("UpdateAsset", { id, previewId: cover.id })
      assert.deepStrictEqual([covered.previewId, covered.previewUrl], [cover.id, cover.previewUrl])
      // The preview is another file, so the asset's own cannot be read off it.
      assert.deepStrictEqual(ComfySchema.assetFile(covered), Option.none())
      assert.deepStrictEqual(yield* comfy("GetAsset", { id }), covered)
      // Without the cover, the asset shows its own file again.
      yield* comfy("DeleteAsset", { id: cover.id })
      const uncovered = yield* comfy("GetAsset", { id })
      assert.deepStrictEqual(
        [uncovered.previewId, ComfySchema.assetFile(uncovered)],
        [undefined, ComfySchema.assetFile(described)]
      )

      assert.deepStrictEqual(
        yield* Effect.flip(comfy("UpdateAsset", { id, previewId: id })),
        refusal("INVALID_BODY", "An asset cannot be its own preview_id.")
      )
      // The asset is there: it is the preview that is not.
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("UpdateAsset", { id, previewId: nobody })),
        refusal("ASSET_NOT_FOUND", `preview_id '${nobody}' does not reference an existing asset`)
      )
      assert.instanceOf(yield* Effect.flip(comfy("UpdateAsset", { id })), ComfyError.AssetRefused)
    })
  )

  it.effect("adds, removes and counts tags", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { id } = yield* upload("cat.png", ["input", "pet"])
      yield* upload("dog.png", ["input"])
      assert.deepStrictEqual(yield* comfy("AddAssetTags", { id, tags: ["pet", "small", "a, b"] }), {
        added: ["a, b", "small"],
        alreadyPresent: ["pet"],
        totalTags: ["a, b", "input", "pet", "small", "uploaded"]
      })
      assert.deepStrictEqual(yield* comfy("RemoveAssetTags", { id, tags: ["pet", "input", "big"] }), {
        removed: ["input", "pet"],
        notPresent: ["big"],
        totalTags: ["a, b", "small", "uploaded"],
        protected: []
      })
      const used = yield* comfy("ListAssetTags", { includeUnused: false })
      assert.deepStrictEqual(used, {
        tags: [
          { name: "uploaded", count: 2 },
          { name: "a, b", count: 1 },
          { name: "input", count: 1 },
          { name: "small", count: 1 }
        ],
        total: 4,
        hasMore: false
      })
      // A tag stays when the last asset loses it.
      assert.deepStrictEqual(yield* comfy("ListAssetTags", { prefix: "p" }), {
        tags: [{ name: "pet", count: 0 }],
        total: 1,
        hasMore: false
      })
      const page = yield* comfy("ListAssetTags", { includeUnused: false, sortBy: "name_asc", limit: 1, offset: 1 })
      assert.deepStrictEqual(page, { tags: [{ name: "input", count: 1 }], total: 4, hasMore: true })

      // RefineAssetTags counts tags on the filtered assets, sorted by count desc then name asc.
      yield* comfy("AddAssetTags", { id, tags: ["0"] })
      assert.deepStrictEqual(yield* comfy("RefineAssetTags", { nameContains: "CAT" }), [
        { name: "0", count: 1 },
        { name: "a, b", count: 1 },
        { name: "small", count: 1 },
        { name: "uploaded", count: 1 }
      ])
      assert.deepStrictEqual(yield* comfy("RefineAssetTags", { limit: 2 }), [
        { name: "uploaded", count: 2 },
        { name: "0", count: 1 }
      ])
      assert.deepStrictEqual(yield* comfy("RefineAssetTags", { tagsAll: ["input"] }), [
        { name: "input", count: 1 },
        { name: "uploaded", count: 1 }
      ])
      assert.deepStrictEqual(yield* comfy("RefineAssetTags", { tagsNone: ["small"] }), [
        { name: "input", count: 1 },
        { name: "uploaded", count: 1 }
      ])
      const conflict = yield* Effect.flip(comfy("RefineAssetTags", { tagsAll: ["a"], tagsNone: ["a"] }))
      assert.instanceOf(conflict, ComfyError.AssetRefused)
      assert.strictEqual(conflict.code, "INVALID_TAG_FILTER")
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("AddAssetTags", { id, tags: ["missing"] })),
        refusal("SYSTEM_TAG_FORBIDDEN", "Tag 'missing' is system-managed and cannot be modified via the API")
      )
    })
  )

  it.effect("says why ComfyUI refuses an upload", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const refusedWith = (payload: Partial<Parameters<typeof comfy<"UploadAsset">>[1]>) =>
        Effect.flip(comfy("UploadAsset", { content: cat, filename: "cat.png", tags: ["input"], ...payload }))
      assert.deepStrictEqual(
        yield* refusedWith({ content: new Uint8Array() }),
        refusal("EMPTY_UPLOAD", "Uploaded file is empty.")
      )
      assert.deepStrictEqual(
        yield* refusedWith({ hash: hashOf(dog) }),
        refusal("HASH_MISMATCH", "Uploaded file hash does not match provided hash.")
      )
      assert.deepStrictEqual(
        yield* refusedWith({ tags: [] }),
        refusal("INVALID_BODY", "tags are required for new asset uploads")
      )
      const roles = refusal("INVALID_BODY", "uploads require exactly one destination role: input, models, or output")
      assert.deepStrictEqual(yield* refusedWith({ tags: ["pet"] }), roles)
      assert.deepStrictEqual(yield* refusedWith({ tags: ["input", "output"] }), roles)
      assert.deepStrictEqual(
        yield* refusedWith({ tags: ["models"] }),
        refusal("INVALID_BODY", "models uploads require exactly one model_type:<folder_name> tag")
      )
      assert.deepStrictEqual(
        yield* refusedWith({ tags: ["models", "model_type:nope"] }),
        refusal("INVALID_BODY", "unknown model category 'nope'")
      )
      assert.deepStrictEqual(
        yield* refusedWith({ tags: ["input", "preview"] }),
        refusal("SYSTEM_TAG_FORBIDDEN", "Tag 'preview' is reserved")
      )
      assert.deepStrictEqual(
        yield* refusedWith({ previewId: nobody }),
        refusal("INVALID_BODY", `preview_id '${nobody}' does not reference an existing asset`)
      )
      assert.instanceOf(yield* refusedWith({ name: String.repeat("n", 513) }), ComfyError.AssetRefused)
      assert.strictEqual((yield* comfy("ListAssets", {})).total, 0)
    })
  )

  it.effect("serves an asset's preview at the URL it gives", () =>
    Effect.gen(function* () {
      const { http } = yield* ComfyConnection.ComfyConnection
      const { previewUrl } = yield* upload("cat.png", ["input"], FakeComfy.imageBytes)
      const response = yield* http.get(yield* Effect.fromNullishOr(previewUrl))
      assert.strictEqual(response.headers["content-type"], "image/png")
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* response.arrayBuffer), FakeComfy.imageBytes))
    })
  )

  it.effect("stores a model where its folder lists it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const asset = yield* upload("ink.safetensors", ["models", "model_type:loras"])
      const file = `${blake3(bytesOf("ink.safetensors"))}.safetensors`
      assert.deepStrictEqual(
        [asset.loaderPath, asset.displayName, asset.previewUrl],
        [file, `loras/${file}`, undefined]
      )
      assert.deepStrictEqual(ComfySchema.assetFile(asset), Option.none())
      assert.deepStrictEqual(yield* comfy("ListModels", { folder: "loras" }), [file])
      assert.deepStrictEqual(yield* comfy("ListModels", { folder: "vae" }), [])
    })
  )

  it.effect("makes an asset of each file a run writes, and exposes its id on every output surface", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const subscription = yield* (yield* ComfyConnection.ComfyConnection).events
      const serverEvents = yield* Stream.toQueue(Stream.fromSubscription(subscription), { capacity: "unbounded" })
      const run = (workflow: typeof Samples.txt2img) => Stream.runCollect(comfy("Run", { workflow }))

      const firstEvents = yield* run(Samples.txt2img)
      const first = Option.getOrThrow(
        Array.findFirst(firstEvents, (event) =>
          ComfySchema.RunEvent.guards.Queued(event) ? Option.some(event.promptId) : Option.none()
        )
      )
      const [made] = (yield* comfy("ListAssets", { tagsAll: ["output"] })).assets
      assert.isDefined(made)
      const expectedRef: ComfySchema.ImageRef = { ...FakeComfy.outputImage, id: made.id }
      assert.deepStrictEqual(
        [made.name, made.promptId, made.tags, made.hash],
        [FakeComfy.outputImage.filename, first, ["output"], hashOf(FakeComfy.imageBytes)]
      )
      assert.deepStrictEqual(ComfySchema.assetFile(made), Option.some(FakeComfy.outputImage))

      // RunEvent.Executed, RunEvent.Succeeded, PromptState.fold, and ServerEvent.Executed carry the asset id.
      const executed = Option.getOrThrow(
        Array.findFirst(firstEvents, (event) =>
          ComfySchema.RunEvent.guards.Executed(event) ? Option.some(event) : Option.none()
        )
      )
      assert.deepStrictEqual(ComfySchema.imagesOf({ [executed.nodeId]: executed.output }), [expectedRef])
      assert.deepStrictEqual(ComfySchema.filesOf({ [executed.nodeId]: executed.output }), [expectedRef])
      const folded = Option.getOrThrow(yield* Stream.runLast(PromptState.fold(Stream.fromIterable(firstEvents))))
      const { outputs } = PromptState.guards.Succeeded(folded) ? folded : assert.fail("it did not succeed")
      assert.deepStrictEqual(ComfySchema.imagesOf(outputs), [expectedRef])

      const rawServerEvents = yield* Queue.takeAll(serverEvents)
      const wsExecuted = Option.getOrThrow(
        Array.findFirst(rawServerEvents, (event) =>
          ComfyEvents.ServerEvent.guards.Executed(event) && event.output !== null
            ? Option.some(event.output)
            : Option.none()
        )
      )
      assert.deepStrictEqual(ComfySchema.imagesOf({ "9": wsExecuted }), [expectedRef])

      // History, WatchPrompt, PromptState.fromHistory, ListJobs and GetJob carry the typed AssetId.
      const [entry] = yield* comfy("GetHistory", { promptId: first })
      assert.isDefined(entry)
      assert.deepStrictEqual(ComfySchema.imagesOf(entry.outputs), [expectedRef])
      assert.deepStrictEqual(ComfySchema.filesOf(entry.outputs), [expectedRef])
      assert.deepStrictEqual(ComfySchema.imagesOf(PromptState.fromHistory(entry).outputs), [expectedRef])
      const watched = yield* ComfySchema.outputsOf(comfy("WatchPrompt", { promptId: first }))
      assert.deepStrictEqual(ComfySchema.imagesOf(watched), [expectedRef])

      const jobs = yield* comfy("ListJobs", {})
      const listedJob = Array.findFirst(jobs.jobs, (job) => job.id === first)
      const listedAssetId: ComfySchema.AssetId | undefined = Option.getOrThrow(listedJob).previewOutput?.id
      assert.strictEqual(listedAssetId, made.id)
      const detail = yield* comfy("GetJob", { promptId: first })
      assert.strictEqual(detail.previewOutput?.id, made.id)
      assert.deepStrictEqual(ComfySchema.imagesOf(detail.outputs ?? {}), [expectedRef])

      // An output ImageRef with `id` passes straight to GetImage and GetAsset.
      assert.isTrue(Bytes.Equivalence(yield* comfy("GetImage", expectedRef), FakeComfy.imageBytes))
      assert.strictEqual(
        (yield* comfy("GetAsset", { id: Option.getOrThrow(Option.fromUndefinedOr(expectedRef.id)) })).id,
        made.id
      )

      // A custom node's non-UUID `id` is omitted rather than dropping the file.
      const customOutputs: ComfySchema.Outputs = {
        "9": { images: [{ ...FakeComfy.outputImage, id: "not-a-uuid" }] }
      }
      assert.deepStrictEqual(ComfySchema.imagesOf(customOutputs), [FakeComfy.outputImage])

      // Run again, the prompt is cached whole, and its file gets another asset.
      const secondEvents = yield* run(Samples.txt2img)
      const second = Option.getOrThrow(
        Array.findFirst(secondEvents, (event) =>
          ComfySchema.RunEvent.guards.Queued(event) ? Option.some(event.promptId) : Option.none()
        )
      )
      const both = yield* comfy("ListAssets", { tagsAll: ["output"] })
      assert.deepStrictEqual(
        Array.map(both.assets, (asset) => asset.promptId),
        [second, first]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("makes an asset of what UploadImage stores", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const image = yield* comfy("UploadImage", { image: cat, filename: "cat.txt", subfolder: "pasted" })
      yield* comfy("UploadImage", { image: cat, filename: "cat.txt", subfolder: "pasted" })
      const { assets } = yield* comfy("ListAssets", {})
      assert.deepStrictEqual(
        Array.map(assets, (asset) => [asset.name, asset.tags, asset.hash, ComfySchema.assetFile(asset)]),
        Array.replicate(["cat.txt", ["input", "pasted", "uploaded"], hashOf(cat), Option.some(image)], 2)
      )
    })
  )

  it.effect("matches ComfyUI self-preview MIME rules and rejects metadata_filter", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { http } = yield* ComfyConnection.ComfyConnection
      const upper = yield* comfy("UploadAsset", {
        content: bytesOf("upper-mime"),
        filename: "pic.bin",
        tags: ["input"],
        mimeType: "IMAGE/PNG"
      })
      assert.isDefined(upper.previewUrl)
      const exr = yield* comfy("UploadAsset", {
        content: bytesOf("exr-mime"),
        filename: "hdr.bin",
        tags: ["input"],
        mimeType: "image/x-exr"
      })
      assert.isUndefined(exr.previewUrl)
      const response = yield* http.get("/api/assets?metadata_filter={}")
      assert.strictEqual(response.status, 400)
      assert.include(yield* response.text, "UNSUPPORTED_PARAM")
      const refineUnsupported = yield* http.get("/api/assets/tags/refine?metadata_filter={}")
      assert.strictEqual(refineUnsupported.status, 400)
      assert.include(yield* refineUnsupported.text, "UNSUPPORTED_PARAM")

      // Of two faults, ComfyUI names the plain parameter before the tags, and
      // `metadata_filter` before both.
      const badTags = "tags_all=a&tags_none=a"
      for (const route of ["/api/assets", "/api/assets/tags/refine"]) {
        for (const [query, code] of [
          [badTags, "INVALID_TAG_FILTER"],
          [`${badTags}&limit=0`, "INVALID_QUERY"],
          [`${badTags}&limit=0&metadata_filter={}`, "UNSUPPORTED_PARAM"]
        ] as const) {
          const refused = yield* http.get(`${route}?${query}`)
          assert.strictEqual(refused.status, 400)
          assert.include(yield* refused.text, code, `${route}?${query}`)
        }
      }
    })
  )
})

layer(FakeComfy.layerClientWith({ assets: true }), { buildPerTest: true })("Assets without hashing", (it) => {
  it.effect("tells CreateAssetFromHash apart as off, and hashes only what is uploaded", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { hash } = yield* upload("cat.png", ["input"], cat)
      assert.strictEqual(hash, hashOf(cat))
      assert.isTrue(yield* comfy("HasAssetHash", { hash: hashOf(cat) }))
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("CreateAssetFromHash", { hash: hashOf(cat) })),
        new ComfyError.AssetsDisabled({ feature: "hashing" })
      )
      yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img }))
      const { assets } = yield* comfy("ListAssets", { tagsAll: ["output"] })
      assert.deepStrictEqual(
        Array.map(assets, (asset) => asset.hash),
        [undefined]
      )
      assert.isFalse(yield* comfy("HasAssetHash", { hash: hashOf(FakeComfy.imageBytes) }))
    })
  )
})

layer(FakeComfy.layerClient, { buildPerTest: true })("Assets that are off", (it) => {
  it.effect("fails every procedure with AssetsDisabled, as ComfyUI starts by default", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const id = nobody
      const features: ComfySchema.ServerFeatures = yield* comfy("GetFeatures")
      const assetsEnabled: boolean | undefined = features.assets
      assert.strictEqual(assetsEnabled, false)
      const errors = yield* Effect.all([
        Effect.flip(comfy("ListAssets", {})),
        Effect.flip(comfy("GetAsset", { id })),
        Effect.flip(comfy("GetAssetContent", { id })),
        Effect.flip(Stream.runCollect(comfy("GetAssetContentStream", { id }))),
        // A `HEAD` answer has no body to say why.
        Effect.flip(comfy("HasAssetHash", { hash: hashOf(cat) })),
        Effect.flip(comfy("UploadAsset", { content: cat, filename: "cat.png", tags: ["input"] })),
        Effect.flip(comfy("CreateAssetFromHash", { hash: hashOf(cat) })),
        Effect.flip(comfy("UpdateAsset", { id, name: "x" })),
        Effect.flip(comfy("DeleteAsset", { id })),
        Effect.flip(comfy("ListAssetTags", {})),
        Effect.flip(comfy("RefineAssetTags", {})),
        Effect.flip(comfy("AddAssetTags", { id, tags: ["x"] })),
        Effect.flip(comfy("RemoveAssetTags", { id, tags: ["x"] }))
      ])
      for (const error of errors) {
        assert.deepStrictEqual<unknown>(error, new ComfyError.AssetsDisabled({ feature: "assets" }))
      }
    })
  )

  it.effect("leaves uploads and runs as they are without it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { http } = yield* ComfyConnection.ComfyConnection
      const events = yield* Stream.runCollect(comfy("Run", { workflow: Samples.txt2img }))
      const promptId = Option.getOrThrow(
        Array.findFirst(events, (event) =>
          ComfySchema.RunEvent.guards.Queued(event) ? Option.some(event.promptId) : Option.none()
        )
      )
      const succeeded = Option.getOrThrow(
        Array.findFirst(events, (event) =>
          ComfySchema.RunEvent.guards.Succeeded(event) ? Option.some(event.outputs) : Option.none()
        )
      )
      assert.deepStrictEqual(ComfySchema.imagesOf(succeeded), [FakeComfy.outputImage])
      assert.isUndefined(ComfySchema.imagesOf(succeeded)[0]?.id)
      const [entry] = yield* comfy("GetHistory", { promptId })
      assert.deepStrictEqual(ComfySchema.imagesOf(entry?.outputs ?? {}), [FakeComfy.outputImage])
      const job = yield* comfy("GetJob", { promptId })
      assert.isUndefined(job.previewOutput?.id)
      const getHash = yield* http.get(`/api/assets/hash/${hashOf(cat)}`)
      assert.strictEqual(getHash.status, 404)
    })
  )
})
