/** The asset commands, over a ComfyUI started with `--enable-assets --enable-asset-hashing`. */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Effect, FileSystem, Layer, Option, Order, Predicate, Schema, Stream, String } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { TestConsole } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfySchema } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { FakeComfy, Samples } from "effect-comfy/testing"
import * as Cli from "../src/Cli.ts"
import { writeDownload } from "../src/internal/download.ts"
import { ephemeralLoopbackServer, nodeServer } from "./nodeServer.ts"

const envWith = (options: FakeComfy.Options) =>
  ComfyClient.layerFromConnection.pipe(
    Layer.provideMerge(
      FakeComfy.layerWith(options).pipe(
        Layer.provideMerge(Layer.merge(ephemeralLoopbackServer(), NodeSocket.layerWebSocketConstructor))
      )
    ),
    Layer.provideMerge(
      Layer.mergeAll(FetchHttpClient.layer, NodeServices.layer, TestConsole.layer, SecureRandom.layerWebCrypto)
    )
  )

const comfy = Cli.run({
  version: "0.0.0",
  server: ({ host, maxPayload }) => nodeServer({ host, maxPayload }),
  client: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
  logClient: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
  connection: Layer.effect(ComfyConnection.ComfyConnection, Effect.service(ComfyConnection.ComfyConnection))
})

const printed = <S extends Schema.Constraint>(schema: S) => {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(schema)))
  return Effect.flatMap(TestConsole.logLines, (lines) => decode(lines.at(-1)))
}

const lastError = Effect.map(TestConsole.errorLines, (lines) => {
  const last = lines.at(-1)
  return Predicate.isString(last) ? last : ""
})

const photo = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped()
  const file = `${directory}/photo.png`
  yield* fs.writeFile(file, FakeComfy.imageBytes)
  return { directory, file }
})

const nobody = "00000000-0000-4000-8000-000000000000"

layer(envWith({ assets: true, assetHashing: true }), { buildPerTest: true })("comfy's asset commands", (it) => {
  it.effect("upload-asset sends a file with its tags and metadata, and get-asset-content writes it back", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { directory, file } = yield* photo
      yield* comfy(["upload-asset", file, "--tag", "input", "--tag", "pets, small", "--user-metadata", '{"rating":5}'])
      const made = yield* printed(ComfySchema.CreatedAsset)
      assert.deepStrictEqual(
        [made.name, made.tags, made.userMetadata],
        ["photo.png", ["input", "pets, small", "uploaded"], { rating: 5 }]
      )
      yield* comfy(["list-assets", "--tags-all", '["input"]'])
      assert.deepStrictEqual(
        Array.map((yield* printed(ComfySchema.AssetsPage)).assets, (asset) => asset.id),
        [made.id]
      )
      yield* comfy(["refine-asset-tags", "--tags-all", '["input"]', "--limit", "2"])
      assert.deepStrictEqual(yield* printed(Schema.Array(ComfySchema.TagCount)), [
        { name: "input", count: 1 },
        { name: "pets, small", count: 1 }
      ])
      const out = `${directory}/saved/photo.png`
      yield* comfy(["get-asset-content", made.id, "--out", out])
      assert.isTrue(Bytes.Equivalence(yield* fs.readFile(out), FakeComfy.imageBytes))
    }).pipe(Effect.scoped)
  )

  it.effect("upload-asset and create-asset-from-hash read the metadata from a file, as update-asset does", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { directory, file } = yield* photo
      yield* fs.writeFileString(`${directory}/meta.json`, '{"rating":5}')
      const metadata = ["--user-metadata", `@${directory}/meta.json`]
      yield* comfy(["upload-asset", file, "--tag", "input", ...metadata])
      const made = yield* printed(ComfySchema.CreatedAsset)
      assert.deepStrictEqual(made.userMetadata, { rating: 5 })
      const hash = Option.getOrThrow(Option.fromUndefinedOr(made.hash))
      yield* comfy(["create-asset-from-hash", hash, "--name", "again", ...metadata])
      assert.deepStrictEqual((yield* printed(ComfySchema.CreatedAsset)).userMetadata, { rating: 5 })
    }).pipe(Effect.scoped)
  )

  it.effect("exposes run output asset ids in CLI list-jobs, get-job and get-history", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      const outputs = yield* ComfySchema.outputsOf(client("Run", { workflow: Samples.txt2img }))
      const [image] = ComfySchema.imagesOf(outputs)
      assert.isDefined(image?.id)
      yield* comfy(["list-jobs"])
      const jobs = yield* printed(ComfySchema.JobsPage)
      assert.strictEqual(jobs.jobs[0]?.previewOutput?.id, image.id)
      const promptId = Option.getOrThrow(Option.fromUndefinedOr(jobs.jobs[0]?.id))
      yield* comfy(["get-job", "--prompt-id", promptId])
      const detail = yield* printed(ComfySchema.JobDetail)
      assert.strictEqual(detail.previewOutput?.id, image.id)
      assert.strictEqual(ComfySchema.imagesOf(detail.outputs ?? {})[0]?.id, image.id)
    }).pipe(Effect.scoped)
  )

  it.effect("create-asset-from-hash makes an asset of a file ComfyUI has, and says when it has none", () =>
    Effect.gen(function* () {
      const { file } = yield* photo
      yield* comfy(["upload-asset", file, "--tag", "input"])
      const made = yield* printed(ComfySchema.CreatedAsset)
      const hash = Option.getOrThrow(Option.fromUndefinedOr(made.hash))
      yield* comfy(["create-asset-from-hash", hash, "--name", "again", "--tag", "mine", "--preview-id", made.id])
      const again = yield* printed(ComfySchema.CreatedAsset)
      assert.deepStrictEqual([again.name, again.hash, again.previewId], ["again", hash, made.id])
      assert.include(again.tags, "mine")

      const unknown = `blake3:${String.repeat("0", 64)}`
      assert.instanceOf(yield* Effect.flip(comfy(["create-asset-from-hash", unknown])), RpcCli.ProcedureFailed)
      assert.include(yield* lastError, "AssetBlobNotFound")
    }).pipe(Effect.scoped)
  )

  it.effect("add-asset-tags and remove-asset-tags take tags as arguments, and remove only with --yes", () =>
    Effect.gen(function* () {
      const { file } = yield* photo
      yield* comfy(["upload-asset", file, "--tag", "input"])
      const { id } = yield* printed(ComfySchema.CreatedAsset)
      yield* comfy(["add-asset-tags", id, "pet", "grey", "input"])
      const added = yield* printed(ComfySchema.AssetTagsAdded)
      assert.deepStrictEqual([added.added, added.alreadyPresent], [["grey", "pet"], ["input"]])
      const unconfirmed = yield* Effect.flip(comfy(["remove-asset-tags", id, "grey"]))
      assert.instanceOf(unconfirmed, RpcCli.ConfirmationRequired)
      yield* comfy(["remove-asset-tags", id, "grey", "--yes"])
      const removed = yield* printed(ComfySchema.AssetTagsRemoved)
      assert.deepStrictEqual([removed.removed, removed.totalTags], [["grey"], ["input", "pet", "uploaded"]])
    }).pipe(Effect.scoped)
  )

  it.effect("print what ComfyUI refuses as JSON, and leave --out as it was", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { file } = yield* photo
      const failures: ReadonlyArray<readonly [args: ReadonlyArray<string>, printed: string]> = [
        [["get-asset-content", nobody, "--out", file], "AssetNotFound"],
        [["add-asset-tags", nobody, "pet"], "AssetNotFound"],
        [["remove-asset-tags", nobody, "pet", "--yes"], "AssetNotFound"],
        [["upload-asset", file, "--tag", "input", "--tag", "output"], "AssetRefused"]
      ]
      for (const [args, error] of failures) {
        assert.instanceOf(yield* Effect.flip(comfy(args)), RpcCli.ProcedureFailed)
        assert.include(yield* lastError, error)
      }
      assert.isTrue(Bytes.Equivalence(yield* fs.readFile(file), FakeComfy.imageBytes))
    }).pipe(Effect.scoped)
  )

  it.effect("leaves a pre-existing --out file intact when a download fails mid-stream", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { directory, file } = yield* photo
      const broken = Stream.concat(Stream.make(new Uint8Array([1, 2, 3])), Stream.fail("broken stream"))
      assert.strictEqual(yield* Effect.flip(writeDownload(broken, file)), "broken stream")
      assert.isTrue(Bytes.Equivalence(yield* fs.readFile(file), FakeComfy.imageBytes))
      assert.deepStrictEqual(yield* fs.readDirectory(directory), ["photo.png"])

      // A download that made its file leaves none, also through a link to nothing.
      const [made, target, link] = [`${directory}/new.png`, `${directory}/target.png`, `${directory}/link.png`]
      yield* fs.symlink(target, link)
      for (const out of [made, link]) {
        assert.strictEqual(yield* Effect.flip(writeDownload(broken, out)), "broken stream")
      }
      assert.deepStrictEqual(Array.sort(yield* fs.readDirectory(directory), Order.String), ["link.png", "photo.png"])
    }).pipe(Effect.scoped)
  )

  it.effect("writes to what --out is: a file with its permissions, a link's target, a device", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { directory, file } = yield* photo
      const bytes = new Uint8Array([1, 2, 3])
      const download = Stream.make(bytes)
      const holds = (path: string) => Effect.map(fs.readFile(path), (read) => Bytes.Equivalence(read, bytes))

      yield* fs.chmod(file, 0o600)
      yield* fs.symlink(file, `${directory}/link.png`)
      yield* writeDownload(download, `${directory}/link.png`)
      assert.strictEqual(yield* fs.readLink(`${directory}/link.png`), file)
      assert.isTrue(yield* holds(file))
      assert.strictEqual((yield* fs.stat(file)).mode & 0o777, 0o600)

      yield* fs.symlink(`${directory}/target.png`, `${directory}/dangling.png`)
      yield* writeDownload(download, `${directory}/dangling.png`)
      assert.isTrue(yield* holds(`${directory}/target.png`))

      yield* writeDownload(download, "/dev/null")

      // A file that can be written, in a folder that cannot.
      const locked = `${directory}/locked`
      yield* fs.makeDirectory(locked)
      yield* fs.writeFile(`${locked}/a.png`, FakeComfy.imageBytes)
      yield* Effect.acquireRelease(fs.chmod(locked, 0o555), () => Effect.orDie(fs.chmod(locked, 0o755)))
      yield* writeDownload(download, `${locked}/a.png`)
      assert.isTrue(yield* holds(`${locked}/a.png`))
      assert.deepStrictEqual(yield* fs.readDirectory(locked), ["a.png"])
    }).pipe(Effect.scoped)
  )
})

layer(envWith({}), { buildPerTest: true })("comfy's asset commands, on a ComfyUI without --enable-assets", (it) => {
  it.effect("say that its Assets API is off", () =>
    Effect.gen(function* () {
      const { file } = yield* photo
      for (const args of [["list-assets"], ["upload-asset", file, "--tag", "input"]]) {
        assert.instanceOf(yield* Effect.flip(comfy(args)), RpcCli.ProcedureFailed)
        assert.include(yield* lastError, "AssetsDisabled")
      }
    }).pipe(Effect.scoped)
  )
})
