/** `comfy upload-image`, `upload-mask` and `get-image`: pictures to and from ComfyUI, as files. */
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { ComfySchema } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { FakeComfy } from "effect-comfy/testing"
import { Unusable } from "../src/internal/unusable.ts"
import { comfy, folderOf, layerWith, parsed, refused } from "./comfy.ts"

const refIn = parsed(ComfySchema.ImageRef)

layer(layerWith({}), { buildPerTest: true })("pictures", (it) => {
  it.effect("are uploaded, and downloaded into a folder it makes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({ "photo.png": FakeComfy.imageBytes })
      const ref = yield* refIn((yield* comfy(["upload-image", at("photo.png"), "--subfolder", "shots"])).out)
      assert.deepStrictEqual(ref, { filename: "photo.png", subfolder: "shots", type: "input" })
      const get = ["get-image", "photo.png", "--subfolder", "shots", "--type", "input"]
      yield* comfy([...get, "--out", at("out/photo.png")])
      assert.deepStrictEqual(yield* fs.readFile(at("out/photo.png")), FakeComfy.imageBytes)

      // ComfyUI makes the alpha anew, as a PNG: black, with the image's alpha.
      yield* comfy([...get, "--channel", "a", "--out", at("out/alpha.png")])
      assert.notDeepEqual(yield* fs.readFile(at("out/alpha.png")), FakeComfy.imageBytes)
    })
  )

  it.effect("take a mask, which ComfyUI keeps as a picture of its own", () =>
    Effect.gen(function* () {
      const at = yield* folderOf({ "photo.png": FakeComfy.imageBytes, "mask.png": FakeComfy.imageBytes })
      yield* comfy(["upload-image", at("photo.png"), "--subfolder", "shots"])
      const original = ["--original-filename", "photo.png", "--original-subfolder", "shots", "--original-type", "input"]
      const { out } = yield* comfy(["upload-mask", at("mask.png"), ...original, "--subfolder", "masks"])
      assert.deepStrictEqual(yield* refIn(out), { filename: "mask.png", subfolder: "masks", type: "input" })
      // ComfyUI answers the same when it has no such original, but then keeps nothing.
      yield* comfy(["get-image", "mask.png", "--subfolder", "masks", "--type", "input", "--out", at("kept.png")])
    })
  )

  it.effect("leave what is at --out alone when ComfyUI has no such file, or it cannot be written", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({ "photo.png": FakeComfy.imageBytes, "kept.png": "kept", "locked.png": "locked" })
      yield* comfy(["upload-image", at("photo.png")])
      yield* fs.chmod(at("locked.png"), 0o444)
      yield* fs.makeDirectory(at("folder"))

      const missing = yield* refused(["get-image", "missing.png", "--out", at("kept.png")])
      assert.instanceOf(missing.error, RpcCli.ProcedureFailed)
      assert.include(missing.err.at(-1), "404")
      assert.strictEqual(yield* fs.readFileString(at("kept.png")), "kept")

      const get = ["get-image", "photo.png", "--type", "input", "--out"]
      const locked = yield* refused([...get, at("locked.png")])
      assert.instanceOf(locked.error, Unusable)
      assert.strictEqual(locked.error.message, `${at("locked.png")}: Permission denied`)
      assert.strictEqual(yield* fs.readFileString(at("locked.png")), "locked")
      const folder = yield* refused([...get, at("folder")])
      assert.instanceOf(folder.error, Unusable)
      assert.strictEqual(folder.error.message, `${at("folder")}: This is not a file`)
      assert.deepStrictEqual(yield* fs.readDirectory(at("folder")), [])
    })
  )
})
