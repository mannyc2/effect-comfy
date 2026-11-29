import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer } from "effect"
import { SecureRandom } from "effect/crypto"
import { ComfyClient } from "effect-comfy"
import { generateImage } from "../src/01-generate-an-image.ts"
import { FakeComfy, FakeComfyLive } from "./fake.ts"

const Env = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(FakeComfyLive),
  Layer.merge(NodeServices.layer),
  Layer.merge(SecureRandom.layerWebCrypto)
)

layer(Env, { buildPerTest: true })("01-generate-an-image", (it) => {
  it.effect("runs the workflow and saves the image ComfyUI made", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const outDir = yield* fs.makeTempDirectoryScoped()
      const files = yield* generateImage({ prompt: "a lighthouse", outDir })
      assert.strictEqual(files.length, 1)
      assert.deepStrictEqual(yield* fs.readFile(files[0] ?? ""), FakeComfy.imageBytes)
    }).pipe(Effect.scoped)
  )
})
