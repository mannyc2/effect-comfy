/** What the fake says of itself: its node classes, models and settings, and the choices its loaders offer. */
import { assert, layer } from "@effect/vitest"
import { Effect, Option, Record } from "effect"
import { ComfyClient } from "../../../src/index.ts"
import { FakeComfy, Samples } from "../../../src/testing/index.ts"
import { type Answer, ask, get } from "./routes.ts"

const answers = (table: Readonly<Record<string, Answer>>) =>
  Effect.gen(function* () {
    const paths = Record.keys(table)
    const answered = yield* Effect.forEach(paths, (path) =>
      Effect.map(ask(get(path)), (answer) => [path, answer] as const)
    )
    assert.deepStrictEqual(Record.fromEntries(answered), table)
  })

const checkpoints = ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]

layer(FakeComfy.layerClient)("The fake as it comes", (it) => {
  it.effect("has the samples' classes, and ComfyUI's own replacements", () =>
    answers({
      "/object_info": [200, Samples.objectInfo],
      "/node_replacements": [200, FakeComfy.nodeReplacements]
    })
  )

  it.effect("has these model folders, and none that only an object has", () =>
    answers({
      "/models": [200, ["checkpoints", "embeddings", "loras", "vae"]],
      "/models/checkpoints": [200, checkpoints],
      "/models/embeddings": [200, ["easynegative.safetensors"]],
      "/models/loras": [200, []],
      "/models/vae": [200, []],
      "/embeddings": [200, ["easynegative"]],
      "/models/nope": [404, ""],
      "/models/toString": [404, ""],
      "/models/__proto__": [404, ""]
    })
  )
})

const upscaler = {
  Upscaler: {
    name: "Upscaler",
    input: { required: { image: ["IMAGE"], scale: ["FLOAT", { default: 2, min: 1, max: 8 }] } },
    output: ["IMAGE"]
  }
}
const systemStats = { system: { os: "nt", comfyui_version: "0.46.4" }, devices: [] }
const features = { supports_preview_metadata: false, max_upload_size: 1024 }

const told = FakeComfy.layerClientWith({
  objectInfo: upscaler,
  models: { unet: ["flux1-dev.safetensors"], upscale_models: [] },
  systemStats,
  features,
  nodeReplacements: {}
})

layer(told)("A fake told what it has", (it) => {
  it.effect("has that, and nothing of its own", () =>
    answers({
      "/object_info": [200, upscaler],
      "/object_info/Upscaler": [200, upscaler],
      // As ComfyUI answers for a class it does not have.
      "/object_info/LoadImage": [200, {}],
      "/models": [200, ["unet", "upscale_models"]],
      "/models/unet": [200, ["flux1-dev.safetensors"]],
      "/models/checkpoints": [404, ""],
      "/embeddings": [200, []],
      "/system_stats": [200, systemStats],
      "/features": [200, features],
      "/node_replacements": [200, {}]
    })
  )
})

const mine = { file: { filename: "mine.png", subfolder: "a", type: "input" as const }, bytes: new Uint8Array([1, 2]) }

layer(FakeComfy.layerClientWith({ files: [mine] }))("A fake told which files it has", (it) => {
  it.effect("has those and its output, and none of the samples' images", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(yield* comfy("GetImage", mine.file), mine.bytes)
      assert.deepStrictEqual(yield* comfy("GetImage", FakeComfy.outputImage), FakeComfy.imageBytes)
      assert.deepStrictEqual(yield* ask(get("/view?filename=cat.png&type=input")), [404, ""])
    })
  )
})

// The definition of each input of a class.
const inputsOf = (classType: string) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const definition = Record.get(yield* comfy("GetObjectInfo", { nodeClass: classType }), classType)
    return Option.getOrUndefined(Option.map(definition, ({ input }) => input.required))
  })

const uploading = {
  LoadImage: {
    name: "LoadImage",
    input: { required: { image: [["a.png"], { image_upload: true }] } },
    output: ["IMAGE"]
  },
  LoadImageOutput: {
    name: "LoadImageOutput",
    input: { required: { image: ["COMBO", { image_upload: true, image_folder: "output" }] } },
    output: ["IMAGE"]
  },
  LoadVideo: {
    name: "LoadVideo",
    input: { required: { file: ["COMBO", { options: [], video_upload: true }] } },
    output: []
  },
  Pick: { name: "Pick", input: { required: { name: [["a.png"], {}] } }, output: [] }
}

const bytes = new Uint8Array([1])

layer(FakeComfy.layerClient)("LoadImage", (it) => {
  it.effect("offers the images in the input folder itself, sorted as Python does", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* Effect.forEach(
        [
          "fixture.png",
          // By code point, so `Z` before `c`; and `JPG` is `jpg`.
          "Zebra.JPG",
          "still.webp",
          // Not images, by the text after the last `.`.
          "notes.txt",
          "png.README",
          "png"
        ],
        (filename) => comfy("UploadImage", { image: bytes, filename })
      )
      yield* comfy("UploadImage", { image: bytes, filename: "nested.png", subfolder: "sub" })
      yield* comfy("UploadImage", { image: bytes, filename: "elsewhere.png", type: "output" })
      assert.deepStrictEqual(yield* inputsOf("LoadImage"), {
        image: [["Zebra.JPG", "cat.png", "dog.png", "fixture.png", "still.webp"], { image_upload: true }]
      })
      yield* (yield* FakeComfy.Fake).clearUploads
      assert.deepStrictEqual(yield* inputsOf("LoadImage"), { image: [["cat.png", "dog.png"], { image_upload: true }] })
    })
  )
})

layer(FakeComfy.layerClientWith({ objectInfo: uploading }))("The classes a fake is told it has", (it) => {
  it.effect("offer an upload of their kind where they upload to the input folder", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* Effect.forEach(["b.png", "c.mp4"], (filename) => comfy("UploadImage", { image: bytes, filename }))
      const classes = Record.keys(uploading)
      assert.deepStrictEqual(yield* Effect.forEach(classes, (classType) => inputsOf(classType)), [
        { image: [["a.png", "b.png"], { image_upload: true }] },
        uploading.LoadImageOutput.input.required,
        { file: ["COMBO", { options: ["c.mp4"], video_upload: true }] },
        uploading.Pick.input.required
      ])
    })
  )
})
