import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Formatter, Layer, Path, Schema } from "effect"
import { ComfyClient } from "effect-comfy"
import { DryRun } from "effect-comfy/testing"
import { type ApiWorkflow, NodeSpec, PngMetadata } from "effect-comfy/workflow"
import { vary } from "../src/05-vary-an-image.ts"
import { FakeComfyLive, Samples } from "./fake.ts"
import { lastQueuedInputs } from "./queued.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive), Layer.merge(NodeServices.layer))

// A PNG as ComfyUI's SaveImage writes it, holding the workflow that made it.
const pngOf = (workflow: ApiWorkflow.ApiWorkflow) =>
  Samples.png(Samples.pngText("prompt", Formatter.formatJson(workflow)))
const savedPng = pngOf(Samples.txt2img)

const withPng = <A, E, R>(bytes: Uint8Array, use: (file: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped()
    const file = path.join(dir, "ComfyUI_00001_.png")
    yield* fs.writeFile(file, bytes)
    return yield* use(file)
  }).pipe(Effect.scoped)

layer(Env, { buildPerTest: true })("05-vary-an-image", (it) => {
  it.effect("runs the image's workflow again with a new seed and the values given", () =>
    withPng(savedPng, (file) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const files = yield* vary({ file, texts: { "6.text": "a fox", "KSampler.steps": "30" } })
        assert.strictEqual(files.length, 1)
        // The fake gives its image the name of the original, as a ComfyUI with an empty output folder does.
        assert.deepStrictEqual(yield* fs.readFile(file), savedPng)
        const sampler = yield* lastQueuedInputs("3")
        assert.strictEqual(sampler["steps"], 30)
        assert.notStrictEqual(sampler["seed"], 156680208700286)
        assert.strictEqual((yield* lastQueuedInputs("6"))["text"], "a fox")
      })
    )
  )

  it.effect("runs an image made with a model that this server lacks, with one that it has", () => {
    const theirs = {
      ...Samples.txt2img,
      "4": { ...Samples.txt2img["4"]!, inputs: { ckpt_name: "theirs.safetensors" } }
    }
    const ours = { ckpt_name: "sd_xl_base_1.0.safetensors" }
    return withPng(pngOf(theirs), (file) =>
      Effect.gen(function* () {
        yield* vary({ file, texts: { "4.ckpt_name": ours.ckpt_name } })
        assert.deepStrictEqual(yield* lastQueuedInputs("4"), ours)
      })
    )
  })

  it.effect("explains a PNG with no workflow in it", () =>
    withPng(Samples.png(), (file) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(vary({ file, texts: {} }))
        assert.instanceOf(error, PngMetadata.InvalidPng)
      })
    )
  )
})

// A dry run names the images as SaveImage does, by its `filename_prefix`.
const Dry = Layer.unwrap(
  Effect.map(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo), (objectInfo) =>
    DryRun.layer({ objectInfo })
  )
).pipe(Layer.merge(NodeServices.layer))

layer(Dry)("05-vary-an-image, of a workflow that saves in two folders", (it) => {
  it.effect("keeps two images of one name apart", () =>
    withPng(
      pngOf({
        ...Samples.txt2img,
        "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "front/fox" } },
        "10": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: "back/fox" } }
      }),
      (file) =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const outDir = path.join(path.dirname(file), "variations")
          assert.sameMembers(
            [...(yield* vary({ file, texts: {} }))],
            [path.join(outDir, "front", "fox_00001_.png"), path.join(outDir, "back", "fox_00001_.png")]
          )
        })
    )
  )
})
