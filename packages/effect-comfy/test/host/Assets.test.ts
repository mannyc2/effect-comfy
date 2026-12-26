/** The Assets API through a host: every procedure, as a remote client calls it. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Record, Stream } from "effect"
import { ComfyConnection, ComfyError, type ComfyHost, ComfySchema } from "../../src/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { openHost, openPoolHost, rpcOf } from "../hosts.ts"
import { gpu1, openFake, openPool, Platform } from "../pools.ts"
import { bytesOf, textOf } from "../uploads.ts"

const { token } = FakeComfy

/** A client of a host of one ComfyUI, which is as `fake` says. */
const ofOne = Effect.fnUntraced(function* (fake: FakeComfy.Options, options?: Partial<ComfyHost.Options>) {
  const { connection } = yield* openFake(fake)
  const { client } = yield* Effect.provideService(openHost(options), ComfyConnection.ComfyConnection, connection)
  return yield* client()
})

/** A host of two ComfyUIs, which are as `fake` says. */
const ofTwo = (fake: FakeComfy.Options) => Effect.flatMap(openPool([{ fake }, { fake }]), (pool) => openPoolHost(pool))

/** A client of each kind of host. */
const clients = {
  "a WebSocket": (fake: FakeComfy.Options) => ofOne(fake),
  HTTP: (fake: FakeComfy.Options) => ofOne(fake, { protocol: "http" }),
  "a host of several": (fake: FakeComfy.Options) => Effect.flatMap(ofTwo(fake), ({ poolClient }) => poolClient()),
  "the address of one of several": (fake: FakeComfy.Options) =>
    Effect.flatMap(ofTwo(fake), ({ client }) => client({ token }, rpcOf(gpu1)))
}

const keeping: FakeComfy.Options = { assets: true, assetHashing: true }

/** The asset id of the first image among `outputs`. */
const idIn = (outputs: ComfySchema.Outputs = {}) => ComfySchema.imagesOf(outputs)[0]?.id

const namesIn = ({ assets }: ComfySchema.AssetsPage) => Array.map(assets, ({ name }) => name)

layer(Platform)("Assets over a host", (test) => {
  test.effect.each(Record.keys(clients))("are uploaded, read, changed and deleted through %s", (kind) =>
    Effect.gen(function* () {
      const comfy = yield* clients[kind](keeping)
      const made = yield* comfy("UploadAsset", {
        content: bytesOf("a cat"),
        filename: "cat.txt",
        tags: ["input", "pet"],
        userMetadata: { rating: 5 }
      })
      const { id } = made
      const hash = yield* Effect.fromNullishOr(made.hash)
      const again = yield* comfy("CreateAssetFromHash", { hash, name: "again", tags: ["pet"] })
      const listed = yield* comfy("ListAssets", { tagsAll: ["pet"], sortBy: "name", sortOrder: "asc" })
      const updated = yield* comfy("UpdateAsset", { id, name: "Tom", previewId: again.id, userMetadata: { rating: 4 } })
      const added = yield* comfy("AddAssetTags", { id, tags: ["pet", "grey"] })
      const removed = yield* comfy("RemoveAssetTags", { id, tags: ["grey"] })
      const tags = yield* comfy("ListAssetTags", { prefix: "pet" })
      const refined = yield* comfy("RefineAssetTags", { tagsAll: ["pet"], limit: 2 })
      assert.deepStrictEqual(
        {
          has: yield* comfy("HasAssetHash", { hash }),
          got: (yield* comfy("GetAsset", { id })).name,
          content: textOf(yield* comfy("GetAssetContent", { id })),
          streamed: yield* Stream.mkString(Stream.decodeText(comfy("GetAssetContentStream", { id }))),
          createdNew: made.createdNew,
          listed: namesIn(listed),
          updated: [updated.name, updated.previewId === again.id, updated.userMetadata],
          added,
          removed: removed.removed,
          tags: tags.tags,
          refined
        },
        {
          has: true,
          got: "Tom",
          content: "a cat",
          streamed: "a cat",
          createdNew: true,
          listed: ["again", "cat.txt"],
          updated: ["Tom", true, { rating: 4 }],
          added: { added: ["grey"], alreadyPresent: ["pet"], totalTags: ["grey", "input", "pet", "uploaded"] },
          removed: ["grey"],
          tags: [{ name: "pet", count: 2 }],
          refined: [
            { name: "pet", count: 2 },
            { name: "input", count: 1 }
          ]
        }
      )

      yield* comfy("DeleteAsset", { id: again.id })
      yield* comfy("DeleteAsset", { id })
      const gone = new ComfyError.AssetNotFound({ id })
      assert.deepStrictEqual<unknown>(yield* Effect.flip(comfy("GetAsset", { id })), gone)
      assert.deepStrictEqual<unknown>(yield* Effect.flip(Stream.runDrain(comfy("GetAssetContentStream", { id }))), gone)
    }).pipe(Effect.scoped)
  )

  test.effect.each(Record.keys(clients))("are named by what a run made, through %s", (kind) =>
    Effect.gen(function* () {
      const comfy = yield* clients[kind](keeping)
      const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")
      const id = idIn(yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img, promptId })))
      assert.isDefined(id)
      const job = yield* comfy("GetJob", { promptId })
      const [entry] = yield* comfy("GetHistory", { promptId })
      assert.deepStrictEqual([job.previewOutput?.id, idIn(job.outputs), idIn(entry?.outputs)], [id, id, id])
      assert.strictEqual((yield* comfy("GetAsset", { id })).name, FakeComfy.outputImage.filename)
    }).pipe(Effect.scoped)
  )

  test.effect.each(Record.keys(clients))("are refused with ComfyUI's code, but not its words, through %s", (kind) =>
    Effect.gen(function* () {
      const comfy = yield* clients[kind](keeping)
      const refused = yield* Effect.flip(comfy("ListAssets", { tagsAll: ["pet"], tagsNone: ["pet"] }))
      assert.instanceOf(refused, ComfyError.AssetRefused)
      assert.deepStrictEqual([refused.code, refused.reason], ["INVALID_TAG_FILTER", undefined])
      const off = yield* Effect.flip((yield* clients[kind]({}))("ListAssets", {}))
      assert.instanceOf(off, ComfyError.AssetsDisabled)
      assert.strictEqual(off.feature, "assets")
    }).pipe(Effect.scoped)
  )
})
