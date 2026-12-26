/**
 * The Assets API of several ComfyUIs, each with a database of its own: what
 * they list together, and where an asset is made. `Finding.test.ts` has the
 * calls about one asset.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Deferred, Effect, Record, Result, Stream, String } from "effect"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { PoolError, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { blake3 } from "../../src/testing/internal/blake3.ts"
import { answers, answersAfter, down, only, passes, passesAfter, refused, up } from "../network.ts"
import { type Gpu, gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { bytesOf, filesOf, loading } from "../uploads.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

const keeping: Gpu = { fake: { assets: true, assetHashing: true } }

/** A file whose bytes are its name, so that files of different names differ. */
const file = (filename: string, tags: ReadonlyArray<string> = ["input"]) => ({
  content: bytesOf(filename),
  filename,
  tags
})

const uploadTo = ({ on }: Pool, id: PoolSchema.BackendId, filename: string, tags?: ReadonlyArray<string>) =>
  on(id, ({ UploadAsset }) => UploadAsset(file(filename, tags)))

const namesIn = ({ assets }: ComfySchema.AssetsPage) => Array.map(assets, ({ name }) => name)

const nobody = ComfySchema.AssetId.make("00000000-0000-4000-8000-000000000000")

/** The calls that ask every ComfyUI, and whether they found anything. */
const lists = {
  ListAssets: ({ pool }: Pool) => Effect.map(pool("ListAssets", {}), ({ total }) => total > 0),
  ListAssetTags: ({ pool }: Pool) => Effect.map(pool("ListAssetTags", {}), ({ total }) => total > 0),
  RefineAssetTags: ({ pool }: Pool) =>
    Effect.map(pool("RefineAssetTags", {}), (tags) => Array.isReadonlyArrayNonEmpty(tags))
}

layer(Platform)("The assets of several ComfyUIs", (test) => {
  test.effect("are listed as one, of which one backend has any further page", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([keeping, keeping])
      yield* uploadTo(opened, gpu0, "a")
      yield* uploadTo(opened, gpu1, "bb")
      yield* uploadTo(opened, gpu0, "ccc")
      yield* uploadTo(opened, gpu1, "dddd")
      const list = (asked: Parameters<typeof opened.pool<"ListAssets">>[1]) => opened.pool("ListAssets", asked)
      const largest = yield* list({ sortBy: "size", limit: 3 })
      assert.deepStrictEqual(
        [namesIn(largest), largest.total, largest.hasMore, largest.nextCursor],
        [["dddd", "ccc", "bb"], 4, true, undefined]
      )

      const first = yield* PoolRouting.withBackend(list({ sortBy: "size", limit: 1 }), gpu1)
      const rest = [
        list({ sortBy: "size", limit: 1, offset: 1 }),
        list({ sortBy: "size", limit: 1, after: first.nextCursor })
      ]
      yield* Effect.forEach(
        rest,
        Effect.fnUntraced(function* (next) {
          assert.instanceOf(yield* Effect.flip(next), PoolError.BackendRequired)
          assert.deepStrictEqual(namesIn(yield* PoolRouting.withBackend(next, gpu1)), ["bb"])
        })
      )
    })
  )

  test.effect("have their tags counted together, also those that are not the most used of any", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([keeping, keeping])
      const { pool } = opened
      // `both` is second on each backend, and first of the two.
      yield* Effect.forEach([gpu0, gpu1], (id) =>
        Effect.forEach([[`of-${id}`, "both"], [`of-${id}`, "both"], [`of-${id}`]], (tags, n) =>
          uploadTo(opened, id, `${id} ${n}`, ["input", ...tags])
        )
      )
      const most = [
        { name: "input", count: 6 },
        { name: "uploaded", count: 6 },
        { name: "both", count: 4 }
      ]
      assert.deepStrictEqual(yield* pool("RefineAssetTags", { limit: 3 }), most)
      assert.deepStrictEqual(yield* pool("ListAssetTags", { limit: 3 }), { tags: most, total: 5, hasMore: true })
      assert.deepStrictEqual(yield* pool("RefineAssetTags", { tagsAll: ["of-gpu-1"], limit: 1 }), [
        { name: "input", count: 3 }
      ])
      const named = yield* pool("ListAssetTags", { prefix: "of-", sortBy: "name_asc", offset: 1 })
      assert.deepStrictEqual(named, { tags: [{ name: "of-gpu-1", count: 3 }], total: 2, hasMore: false })
      assert.deepStrictEqual(yield* PoolRouting.withBackend(pool("ListAssetTags", { prefix: "of-" }), gpu0), {
        tags: [{ name: "of-gpu-0", count: 3 }],
        total: 1,
        hasMore: false
      })
      const [asset] = (yield* pool("ListAssets", { tagsAll: ["of-gpu-1"], tagsNone: ["both"] })).assets
      assert.isDefined(asset)
      yield* pool("AddAssetTags", { id: asset.id, tags: ["for-now"] })
      yield* pool("RemoveAssetTags", { id: asset.id, tags: ["for-now"] })
      const forNow = Effect.map(
        Effect.all([
          pool("ListAssetTags", { prefix: "for-" }),
          pool("ListAssetTags", { prefix: "for-", includeUnused: false })
        ]),
        (pages) => Array.map(pages, ({ tags }) => tags)
      )
      assert.deepStrictEqual(yield* forNow, [[{ name: "for-now", count: 0 }], []])
    })
  )

  test.effect("have all their tags counted, when a backend has more than it gives at once", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([keeping, keeping])
      yield* uploadTo(opened, gpu0, "many", ["input", ...Array.makeBy(1500, (n) => `tag ${n}`)])
      yield* uploadTo(opened, gpu1, "one", ["input", "tag 1499"])
      const { tags, total } = yield* opened.pool("ListAssetTags", { limit: 3 })
      assert.strictEqual(total, 1502)
      assert.deepStrictEqual(tags, [
        { name: "input", count: 2 },
        { name: "tag 1499", count: 2 },
        { name: "uploaded", count: 2 }
      ])
    })
  )

  test.effect.each(Record.keys(lists))(
    "are those of the others for %s while one keeps none or is down, and none when no backend keeps any",
    (call) =>
      Effect.gen(function* () {
        const ask = Effect.fnUntraced(function* (
          gpus: ReadonlyArray<Gpu>,
          change?: (opened: Pool) => Effect.Effect<void>
        ) {
          const opened = yield* openPool(gpus)
          yield* uploadTo(opened, gpu1, "cat.txt").pipe(Effect.when(Effect.succeed(gpus[1] === keeping)))
          yield* change?.(opened) ?? Effect.void
          return yield* Effect.match(lists[call](opened), {
            onSuccess: (isFound) => (isFound ? "found" : "nothing"),
            onFailure: ({ name }) => name
          })
        }, Effect.scoped)
        const tooOld = { ...up, http: only("/api/", answers({}, 404)) }
        assert.deepStrictEqual(
          yield* Effect.all({
            oneKeepsNone: ask([{}, keeping]),
            oneIsDown: ask([keeping, keeping], ({ reach }) => reach(gpu0, down)),
            noneKeepsAny: ask([{}, {}]),
            orIsTooOldTo: ask([{}, {}], ({ reach }) => reach(gpu0, tooOld))
          }),
          {
            oneKeepsNone: "found",
            oneIsDown: "found",
            noneKeepsAny: "AssetsDisabled",
            orIsTooOldTo: "AssetsDisabled"
          }
        )
      })
  )

  test.effect("are refused for what is asked, not for a backend that keeps none", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([{}, keeping])
      const failed = yield* Effect.flip(pool("ListAssets", { tagsAll: ["a"], tagsNone: ["a"] }))
      assert.instanceOf(failed, ComfyError.AssetRefused)
      assert.strictEqual(failed.code, "INVALID_TAG_FILTER")
    })
  )
})

/** How the pool is, and what it is asked, when an asset is made. gpu-1 is taken only for a reason. */
interface Making {
  /** A pool of gpu-0 alone. */
  readonly isAlone?: boolean
  /** Which backends have the bytes already. */
  readonly bytesOn?: ReadonlyArray<PoolSchema.BackendId>
  readonly previewOn?: PoolSchema.BackendId | "nowhere"
  readonly keepsNone?: PoolSchema.BackendId
  readonly isDrained?: PoolSchema.BackendId
  readonly isDown?: PoolSchema.BackendId
  /** Whether gpu-0 has the bytes no more by the time it is asked to make the asset. */
  readonly areGone?: boolean
  readonly named?: PoolSchema.BackendId
  readonly tags?: ReadonlyArray<string>
}

const bytesGone = answers({ error: { code: "ASSET_NOT_FOUND", message: "gone", details: {} } }, 404)

const text = "the bytes of new.txt"
const hashOfText = ComfySchema.AssetHash.make(`blake3:${blake3(bytesOf(text))}`)

const makes = {
  UploadAsset: ({ pool }: Pool, previewId?: ComfySchema.AssetId) =>
    pool("UploadAsset", { ...file("new.txt"), content: bytesOf(text), previewId }),
  CreateAssetFromHash: ({ pool }: Pool, previewId?: ComfySchema.AssetId) =>
    pool("CreateAssetFromHash", { hash: hashOfText, name: "new.txt", previewId })
}

/** The backend that the new asset is on, and why it isn't on one tried before, or why it isn't made. */
const placeOf = Effect.fnUntraced(function* (call: keyof typeof makes, making: Making) {
  const { areGone = false, bytesOn = [], isAlone = false, previewOn } = making
  const gpu = (id: PoolSchema.BackendId, tag: string): Gpu => ({
    ...(making.keepsNone === id ? {} : keeping),
    tags: [PoolSchema.BackendTag.make(tag)]
  })
  const opened = yield* openPool([gpu(gpu0, "small"), ...(isAlone ? [] : [gpu(gpu1, "big")])], { order: [gpu0, gpu1] })
  const { backends, on, reach } = opened
  yield* Effect.forEach(bytesOn, (id) =>
    on(id, ({ UploadAsset }) => UploadAsset({ content: bytesOf(text), filename: "old.txt", tags: ["input"] }))
  )
  const previewId =
    previewOn === undefined || previewOn === "nowhere"
      ? previewOn && nobody
      : (yield* uploadTo(opened, previewOn, "cover.png")).id
  if (bytesOn.length === 2) {
    // The first says that it has the bytes well before the second does.
    const isTold = yield* Deferred.make<void>()
    const tells = answersAfter(Deferred.succeed(isTold, undefined))
    yield* reach(gpu0, {
      ...up,
      http: ({ path }) =>
        path === "/api/assets/from-hash" && areGone
          ? bytesGone
          : String.startsWith(path, "/api/assets/hash/")
            ? tells
            : passes
    })
    yield* reach(gpu1, { ...up, http: only("/api/assets/hash/", passesAfter(Deferred.await(isTold))) })
  }
  // A pool of one has nothing to look up before it asks for the asset.
  yield* isAlone ? reach(gpu0, { ...up, http: ({ method }) => (method === "POST" ? passes : refused) }) : Effect.void
  yield* making.isDrained === undefined ? Effect.void : backends.drain(making.isDrained)
  yield* making.isDown === undefined ? Effect.void : reach(making.isDown, down)
  const routed = PoolRouting.withTags(makes[call](opened, previewId), making.tags ?? [])
  const made = yield* Effect.result(making.named === undefined ? routed : PoolRouting.withBackend(routed, making.named))
  if (Result.isFailure(made)) {
    return made.failure.name
  }
  yield* isAlone ? reach(gpu0, up) : Effect.void
  const holders = yield* Effect.filter(isAlone ? [gpu0] : [gpu0, gpu1], (id) =>
    on(id, ({ GetAsset }) => Effect.isSuccess(GetAsset({ id: made.success.id })))
  )
  const refusals = Array.map(yield* opened.failovers, ([, from, , reason]) => `${from}: ${reason}`)
  const place = Array.join(Array.appendAll(holders, refusals), ", not ")
  if (making.named !== undefined) {
    assert.deepStrictEqual(yield* opened.decisions, [[call, place, true]])
  }
  return place
}, Effect.scoped)

layer(Platform)("An asset that a pool is asked for", (test) => {
  test.effect.each<readonly [call: keyof typeof makes, making: Making, place: string]>([
    ["UploadAsset", {}, "gpu-0"],
    ["UploadAsset", { named: gpu1 }, "gpu-1"],
    ["UploadAsset", { tags: ["big"] }, "gpu-1"],
    ["UploadAsset", { isDrained: gpu0 }, "gpu-1"],
    ["UploadAsset", { isDrained: gpu0, named: gpu0 }, "gpu-0"],
    ["UploadAsset", { keepsNone: gpu0 }, "gpu-1, not gpu-0: AssetsDisabled(assets)"],
    // An asset and its preview are records of one database.
    ["UploadAsset", { previewOn: gpu1 }, "gpu-1"],
    ["UploadAsset", { previewOn: gpu1, isDrained: gpu1 }, "NoAvailableBackend"],
    ["UploadAsset", { previewOn: gpu1, isDown: gpu1 }, "ComfyRequestError"],
    ["UploadAsset", { previewOn: "nowhere" }, "AssetRefused"],
    ["UploadAsset", { isAlone: true }, "gpu-0"],
    ["UploadAsset", { isAlone: true, previewOn: gpu0 }, "gpu-0"],
    ["UploadAsset", { isAlone: true, previewOn: "nowhere" }, "AssetRefused"],
    ["UploadAsset", { isAlone: true, tags: ["big"] }, "NoAvailableBackend"],
    ["UploadAsset", { isAlone: true, isDrained: gpu0 }, "NoAvailableBackend"],
    ["CreateAssetFromHash", { bytesOn: [gpu1] }, "gpu-1"],
    ["CreateAssetFromHash", { bytesOn: [gpu1], named: gpu0 }, "AssetBlobNotFound"],
    ["CreateAssetFromHash", { bytesOn: [gpu1], isDrained: gpu1 }, "NoAvailableBackend"],
    ["CreateAssetFromHash", { bytesOn: [gpu0, gpu1] }, "gpu-0"],
    ["CreateAssetFromHash", { bytesOn: [gpu0, gpu1], isDrained: gpu0 }, "gpu-1"],
    ["CreateAssetFromHash", { bytesOn: [gpu0, gpu1], tags: ["big"] }, "gpu-1"],
    ["CreateAssetFromHash", { bytesOn: [gpu0, gpu1], areGone: true }, "gpu-1, not gpu-0: AssetBlobNotFound"],
    ["CreateAssetFromHash", { bytesOn: [gpu0, gpu1], previewOn: gpu1 }, "gpu-1"],
    ["CreateAssetFromHash", { bytesOn: [gpu0], previewOn: gpu1 }, "AssetRefused"],
    ["CreateAssetFromHash", { bytesOn: [gpu0], isAlone: true }, "gpu-0"],
    ["CreateAssetFromHash", { bytesOn: [gpu0], isAlone: true, previewOn: gpu0 }, "gpu-0"],
    ["CreateAssetFromHash", { bytesOn: [gpu0], isAlone: true, tags: ["big"] }, "NoAvailableBackend"],
    ["CreateAssetFromHash", { bytesOn: [gpu0], isAlone: true, isDrained: gpu0 }, "NoAvailableBackend"],
    ["CreateAssetFromHash", { bytesOn: [gpu0], isAlone: true, isDrained: gpu0, named: gpu0 }, "gpu-0"],
    ["CreateAssetFromHash", { isAlone: true }, "AssetBlobNotFound"]
  ])("by %s, with %j, is made on, or not for: %s", ([call, making, place]) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* placeOf(call, making), place)
    })
  )

  test.effect.each(Record.keys(makes))("by %s is a file that a run loads on any backend", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([keeping, keeping], { order: [gpu0, gpu1] })
      const { fakes, on, pool } = opened
      yield* on(gpu0, ({ UploadAsset }) => UploadAsset({ ...file("old.txt"), content: bytesOf(text) }))
      const image = ComfySchema.filePath(yield* Effect.fromOption(ComfySchema.assetFile(yield* makes[call](opened))))
      yield* Stream.runDrain(PoolRouting.withBackend(pool("Run", { workflow: loading(image) }), gpu1))
      assert.deepStrictEqual(yield* filesOf({ fakes: Array.drop(fakes, 1) }), [[`${image}: ${text}`]])
    })
  )

  test.effect("is also each picture that a run makes", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([keeping, keeping])
      const run = PoolRouting.withBackend(pool("Run", { workflow: Samples.txt2img }), gpu1)
      const [picture] = ComfySchema.imagesOf(yield* ComfySchema.outputsOf(run))
      assert.isDefined(picture?.id)
      assert.strictEqual((yield* pool("GetAsset", { id: picture.id })).name, picture.filename)
      assert.isTrue(Bytes.Equivalence(yield* pool("GetImage", picture), FakeComfy.imageBytes))
      const { jobs } = yield* pool("ListJobs", {})
      assert.deepStrictEqual(
        Array.map(jobs, ({ previewOutput }) => previewOutput?.id),
        [picture.id]
      )
    })
  )
})
