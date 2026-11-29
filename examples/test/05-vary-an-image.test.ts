import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Path, Schema } from "effect"
import { ComfyClient } from "effect-comfy"
import { PngMetadata } from "effect-comfy/workflow"
import { vary } from "../src/05-vary-an-image.ts"
import { FakeComfyLive, Samples } from "./fake.ts"
import { lastQueuedInputs } from "./queued.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive), Layer.merge(NodeServices.layer))

// A PNG as ComfyUI's SaveImage writes it, holding the workflow that made it.
const savedPng = Effect.map(Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(Samples.txt2img), (json) =>
  Samples.png(Samples.pngText("prompt", json))
)

const withPng = <A, E, R>(
  bytes: Effect.Effect<Uint8Array, E, R>,
  use: (file: string, dir: string) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped()
    const file = path.join(dir, "ComfyUI_00001_.png")
    yield* fs.writeFile(file, yield* bytes)
    return yield* use(file, dir)
  }).pipe(Effect.scoped)

layer(Env, { buildPerTest: true })("05-vary-an-image", (it) => {
  it.effect("runs the image's workflow again with a new seed and the values given", () =>
    withPng(savedPng, (file, outDir) =>
      Effect.gen(function* () {
        const files = yield* vary({ file, texts: { "6.text": "a fox", "KSampler.steps": "30" }, outDir })
        assert.strictEqual(files.length, 1)
        const sampler = yield* lastQueuedInputs("3")
        assert.strictEqual(sampler["steps"], 30)
        assert.notStrictEqual(sampler["seed"], 156680208700286)
        assert.strictEqual((yield* lastQueuedInputs("6"))["text"], "a fox")
      })
    )
  )

  it.effect("explains a PNG with no workflow in it", () =>
    withPng(Effect.succeed(Samples.png()), (file, outDir) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(vary({ file, texts: {}, outDir }))
        assert.instanceOf(error, PngMetadata.InvalidPng)
      })
    )
  )
})
