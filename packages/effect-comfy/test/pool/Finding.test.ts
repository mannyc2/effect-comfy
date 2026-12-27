/**
 * What one of a pool's ComfyUIs has and the others may not: a model file, a
 * node class, an asset, an upload. The pool asks each of them for it.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Deferred, Effect, MutableRef, Predicate, Record, Schema, Stream, String } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { PoolRouting, type PoolSchema } from "../../src/pool/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { answers, answersAfter, down, only, passes, type Route, type Router, silent, streams, up } from "../network.ts"
import { type Gpu, gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { bytesOf, loading, textOf } from "../uploads.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>
type Client = Pool["pool"]

const withClass = (name: string) => ({
  ...Samples.objectInfo,
  [name]: { name, input: { required: { image: ["IMAGE", {}] } }, output: ["IMAGE"] }
})

const plain: Gpu = { fake: { assets: true, assetHashing: true } }
const special: Gpu = {
  fake: {
    ...plain.fake,
    models: { loras: ["ink.safetensors"] },
    modelMetadata: { loras: { "ink.safetensors": { style: "ink" } } },
    objectInfo: withClass("Sharpen")
  }
}

/** What a call gives, or what is missing when it fails. */
const saysOf = <E extends { readonly name: string }>(call: Effect.Effect<string, E>) =>
  Effect.match(call, {
    onSuccess: (text) => text,
    onFailure: (error) => {
      if (Schema.is(ComfyError.ModelMetadataNotFound)(error)) {
        return `no ${error.missing}`
      }
      if (Schema.is(ComfyError.NodeSlotNotFound)(error)) {
        return `no such ${error.missing}, but ${Array.join(error.choices, ",") || "nothing"}`
      }
      if (Schema.is(ComfyError.ComfyRequestError)(error)) {
        return Predicate.isTagged(error.reason, "ComfyUnreachable") ? "unreachable" : `status ${error.status}`
      }
      return error.name
    }
  })

const cat: ComfySchema.ImageRef = { filename: "cat.txt", subfolder: "", type: "input" }

/** Gives a ComfyUI an asset and an upload that the pool knows nothing of. */
const giveCat = ({ on }: Pool, id: PoolSchema.BackendId) =>
  on(id, ({ UploadAsset, UploadImage }) =>
    Effect.andThen(
      UploadImage({ image: bytesOf("a cat"), filename: cat.filename }),
      UploadAsset({ content: bytesOf("a cat"), filename: cat.filename, tags: ["input", "pet"] })
    )
  )

const nobody = {
  id: ComfySchema.AssetId.make("00000000-0000-4000-8000-000000000000"),
  hash: ComfySchema.AssetHash.make(`blake3:${String.repeat("0", 64)}`)
}

interface Named {
  readonly id: ComfySchema.AssetId
  readonly hash?: ComfySchema.AssetHash | undefined
}

const calls = {
  GetModelMetadata: (pool: Client) =>
    saysOf(
      Effect.map(pool("GetModelMetadata", { folder: "loras", filename: "ink.safetensors" }), ({ style }) => `${style}`)
    ),
  SuggestNodes: (pool: Client) =>
    saysOf(
      Effect.map(pool("SuggestNodes", { nodeClass: "Sharpen" }), ({ inputs }) =>
        Array.join(
          Array.map(inputs, ({ name }) => name),
          ","
        )
      )
    ),
  GetAsset: (pool: Client, { id }: Named) => saysOf(Effect.map(pool("GetAsset", { id }), ({ name }) => name)),
  GetAssetContent: (pool: Client, { id }: Named) =>
    saysOf(Effect.map(pool("GetAssetContent", { id }), (bytes) => textOf(bytes))),
  GetAssetContentStream: (pool: Client, { id }: Named) =>
    saysOf(Stream.mkString(Stream.decodeText(pool("GetAssetContentStream", { id })))),
  UpdateAsset: (pool: Client, { id }: Named) =>
    saysOf(Effect.map(pool("UpdateAsset", { id, name: "tom.txt" }), ({ name }) => name)),
  AddAssetTags: (pool: Client, { id }: Named) =>
    saysOf(Effect.map(pool("AddAssetTags", { id, tags: ["fluffy"] }), ({ added }) => Array.join(added, ","))),
  RemoveAssetTags: (pool: Client, { id }: Named) =>
    saysOf(Effect.map(pool("RemoveAssetTags", { id, tags: ["pet"] }), ({ removed }) => Array.join(removed, ","))),
  DeleteAsset: (pool: Client, { id }: Named) => saysOf(Effect.as(pool("DeleteAsset", { id }), "deleted")),
  HasAssetHash: (pool: Client, { hash = nobody.hash }: Named) =>
    saysOf(Effect.map(pool("HasAssetHash", { hash }), (has) => (has ? "yes" : "no"))),
  CreateAssetFromHash: (pool: Client, { hash = nobody.hash }: Named) =>
    saysOf(Effect.map(pool("CreateAssetFromHash", { hash, name: "copy.txt" }), ({ name }) => name)),
  GetImage: (pool: Client) => saysOf(Effect.map(pool("GetImage", cat), (bytes) => textOf(bytes))),
  GetImageStream: (pool: Client) => saysOf(Stream.mkString(Stream.decodeText(pool("GetImageStream", cat))))
}

const circuitBreaker = { tripPolicy: CircuitBreaker.consecutive(1), openDuration: "60 seconds" } as const

/** What a call says when `gpu-1` has what it is about, or neither has, while one is `down` or `out` of use. */
const ask = Effect.fnUntraced(function* (
  call: keyof typeof calls,
  {
    isThere,
    isDown,
    isOut
  }: {
    readonly isThere: boolean
    readonly isDown?: PoolSchema.BackendId
    readonly isOut?: PoolSchema.BackendId
  }
) {
  const opened = yield* openPool([plain, isThere ? special : plain], { circuitBreaker })
  const named = isThere ? yield* giveCat(opened, gpu1) : nobody
  yield* isDown === undefined ? Effect.void : opened.reach(isDown, down)
  yield* isOut === undefined ? Effect.void : Effect.flip(opened.inCircuit(isOut, Effect.fail("down")))
  return yield* calls[call](opened.pool, named)
}, Effect.scoped)

layer(Platform)("A pool asked for what one of its ComfyUIs has", (test) => {
  test.effect.each<readonly [call: keyof typeof calls, found: string, missing: string]>([
    ["GetModelMetadata", "ink", "no file"],
    ["SuggestNodes", "image", "no such class, but nothing"],
    ["GetAsset", "cat.txt", "AssetNotFound"],
    ["GetAssetContent", "a cat", "AssetNotFound"],
    ["GetAssetContentStream", "a cat", "AssetNotFound"],
    ["UpdateAsset", "tom.txt", "AssetNotFound"],
    ["AddAssetTags", "fluffy", "AssetNotFound"],
    ["RemoveAssetTags", "pet", "AssetNotFound"],
    ["DeleteAsset", "deleted", "AssetNotFound"],
    ["HasAssetHash", "yes", "no"],
    ["CreateAssetFromHash", "copy.txt", "AssetBlobNotFound"],
    ["GetImage", "a cat", "status 404"],
    ["GetImageStream", "a cat", "status 404"]
  ])("%s finds it, and says there is none only when each of them says so", ([call, found, missing]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* Effect.all({
          one: ask(call, { isThere: true }),
          anotherIsDown: ask(call, { isThere: true, isDown: gpu0 }),
          itsOwnIsDown: ask(call, { isThere: true, isDown: gpu1 }),
          none: ask(call, { isThere: false }),
          noneAndOneIsDown: ask(call, { isThere: false, isDown: gpu0 }),
          noneAndOneIsOut: ask(call, { isThere: false, isOut: gpu1 })
        }),
        {
          one: found,
          anotherIsDown: found,
          itsOwnIsDown: "unreachable",
          none: missing,
          noneAndOneIsDown: "unreachable",
          noneAndOneIsOut: "NoAvailableBackend"
        }
      )
    })
  )

  // The one that takes what several have waits for each, to choose among them.
  test.effect.each(Array.filter(Record.keys(calls), (call) => call !== "CreateAssetFromHash"))(
    "%s does not wait for one that is slow",
    (call) =>
      Effect.gen(function* () {
        const opened = yield* openPool([plain, special])
        const named = yield* giveCat(opened, gpu1)
        yield* opened.reach(gpu0, { ...up, http: silent })
        assert.notStrictEqual(yield* calls[call](opened.pool, named), "unreachable")
      })
  )

  test.effect.each(Record.keys(calls))("%s asks no other than the one it is told to", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([plain, special])
      const named = yield* giveCat(opened, gpu1)
      yield* opened.reach(gpu0, down)
      const { pool } = opened
      assert.strictEqual(yield* PoolRouting.withBackend(calls[call](pool, named), gpu0), "unreachable")
      assert.notStrictEqual(yield* PoolRouting.withBackend(calls[call](pool, named), gpu1), "unreachable")
    })
  )
})

const refusal = { error: { code: "INVALID_REQUEST", message: "no", details: {} } }

/** A ComfyUI that answers every request with `http`, when it is given. */
interface Answering extends Gpu {
  readonly http?: Route
}

const calledMask = (pool: Client) =>
  saysOf(Effect.as(pool("SuggestNodes", { nodeClass: "Sharpen", input: "mask" }), "found"))

layer(Platform)("A pool asked for what none of its ComfyUIs has", (test) => {
  test.effect.each<
    readonly [
      name: string,
      ask: (pool: Client, named: Named) => Effect.Effect<string>,
      most: Answering,
      least: Answering,
      says: string
    ]
  >([
    [
      "the file has no metadata, not that another lacks the file",
      calls.GetModelMetadata,
      { fake: { models: { loras: ["ink.safetensors"] } } },
      { fake: { models: { loras: [] } } },
      "no metadata"
    ],
    [
      "the folder lacks the file, not that another lacks the folder",
      calls.GetModelMetadata,
      { fake: { models: { loras: [] } } },
      { fake: { models: { checkpoints: [] } } },
      "no file"
    ],
    [
      "the class lacks the input, not that another has a class of a similar name",
      calledMask,
      { fake: { objectInfo: withClass("Sharpen") } },
      { fake: { objectInfo: withClass("Sharpener") } },
      "no such input, but image"
    ],
    [
      "which class has a similar name, not that another has none",
      calledMask,
      { fake: { objectInfo: withClass("Sharpener") } },
      {},
      "no such class, but Sharpener"
    ],
    [
      "it refuses to tell, not that another has no such asset",
      calls.GetAsset,
      { http: answers(refusal, 400) },
      plain,
      "AssetRefused"
    ],
    ["there is no such asset, not that another keeps none", calls.GetAsset, plain, {}, "AssetNotFound"],
    ["it has no such file, not that another keeps no assets", calls.HasAssetHash, plain, {}, "no"],
    ["it has no such file to make an asset of", calls.CreateAssetFromHash, plain, {}, "AssetBlobNotFound"],
    ["it keeps no assets", calls.HasAssetHash, {}, {}, "AssetsDisabled"],
    [
      "it keeps no assets, not that another is too old to",
      calls.GetAsset,
      {},
      { http: answers({}, 404) },
      "AssetsDisabled"
    ],
    [
      "it is too old to keep assets",
      calls.GetAsset,
      { http: answers({}, 404) },
      { http: answers({}, 404) },
      "status 404"
    ]
  ])("says of the one that knows the most that %s", ([, call, most, least, says]) =>
    Effect.gen(function* () {
      const answer = Effect.fnUntraced(function* (gpus: ReadonlyArray<Answering>) {
        const { pool, reach } = yield* openPool(Array.map(gpus, ({ http: _, ...gpu }) => gpu))
        yield* Effect.forEach(gpus, ({ http = passes }, index) => reach(index === 0 ? gpu0 : gpu1, { ...up, http }))
        return yield* call(pool, nobody)
      }, Effect.scoped)
      assert.deepStrictEqual(yield* Effect.all([answer([most, least]), answer([least, most])]), [says, says])
    })
  )
})

const reads = {
  GetImage: (pool: Client, ref: ComfySchema.ImageRef) => pool("GetImage", ref),
  GetImageStream: (pool: Client, ref: ComfySchema.ImageRef) =>
    Effect.map(Stream.runCollect(pool("GetImageStream", ref)), (chunks) => Bytes.concat(chunks))
}

/** Counts the requests of one path that a ComfyUI gets. */
const counting = (path: string) => {
  const count = MutableRef.make(0)
  const http: Router = (request) => {
    MutableRef.update(count, (n) => (String.startsWith(request.path, path) ? n + 1 : n))
    return passes
  }
  return { count: Effect.sync(() => MutableRef.get(count)), network: { ...up, http } }
}

layer(Platform)("An upload that a pool reads", (test) => {
  // Bytes that differ from one place to the next, so that pieces out of order show.
  const video = new Uint8Array(Array.makeBy(150 * 1024 + 3, (index) => index % 251))
  const clip: ComfySchema.ImageRef = { filename: "clip.mp4", subfolder: "", type: "input" }
  const giveClip = ({ on }: Pool, id: PoolSchema.BackendId) =>
    on(id, ({ UploadImage }) => UploadImage({ image: video, filename: clip.filename }))

  test.effect.each(Record.keys(reads))("%s gives whole, from where it was found the last time", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* giveClip(opened, gpu1)
      const { count, network } = counting("/api/view")
      yield* opened.reach(gpu0, network)
      const read = reads[call](opened.pool, clip)
      assert.isTrue(Bytes.Equivalence(yield* read, video))
      const asked = yield* count
      assert.isTrue(Bytes.Equivalence(yield* read, video))
      assert.strictEqual(yield* count, asked)

      // Another that has it takes over, though the pool did not know.
      yield* giveClip(opened, gpu0)
      yield* opened.reach(gpu1, down)
      assert.isTrue(Bytes.Equivalence(yield* read, video))
    })
  )

  test.effect.each(Record.keys(reads))("%s asks one alone of several that are known to have it", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* PoolRouting.withBackend(opened.pool("UploadImage", { image: video, filename: clip.filename }), gpu0)
      yield* Stream.runDrain(PoolRouting.withBackend(opened.pool("Run", { workflow: loading(clip.filename) }), gpu1))
      const [first, second] = [counting("/api/view"), counting("/api/view")]
      yield* opened.reach(gpu0, first.network)
      yield* opened.reach(gpu1, second.network)
      assert.isTrue(Bytes.Equivalence(yield* reads[call](opened.pool, clip), video))
      assert.deepStrictEqual(yield* Effect.all([first.count, second.count]), [1, 0])
    })
  )

  test.effect("is read from the first to answer, which closes the request to one that is slower", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* giveClip(opened, gpu0)
      const isAsked = yield* Deferred.make<void>()
      const isClosed = yield* Deferred.make<void>()
      const slow = Stream.fromEffect(Effect.andThen(Deferred.succeed(isAsked, undefined), Effect.never)).pipe(
        Stream.ensuring(Deferred.succeed(isClosed, undefined))
      )
      yield* opened.reach(gpu0, { ...up, http: only("/api/view", answersAfter(Deferred.await(isAsked))) })
      yield* opened.reach(gpu1, { ...up, http: only("/api/view", streams(slow)) })
      const chunks = yield* opened.pool("GetImageStream", clip).pipe(
        Stream.tap(() => Deferred.await(isClosed)),
        Stream.runCollect
      )
      assert.isTrue(Bytes.Equivalence(Bytes.concat(chunks), video))
    })
  )

  test.effect.each(Record.keys(reads))(
    "%s takes the first one's word for on a disk they share, and asks the next only when it has none",
    (call) =>
      Effect.gen(function* () {
        const opened = yield* openPool([{}, {}], { storage: "shared", order: [gpu0, gpu1] })
        // Two fakes have a disk each, so only the second has it.
        yield* giveClip(opened, gpu1)
        const read = reads[call](opened.pool, clip)
        assert.strictEqual(yield* saysOf(Effect.as(read, "found")), "status 404")
        yield* opened.reach(gpu0, down)
        assert.isTrue(Bytes.Equivalence(yield* read, video))
      })
  )
})
