import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Layer, Order, Path, Predicate } from "effect"
import { TestConsole } from "effect/testing"
import { ComfyClient, type ComfySchema } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { FakeComfy } from "effect-comfy/testing"
import { nothingSaved, saveFiles, UnsafeOutputPath } from "../src/internal/outputs.ts"
import { Unusable } from "../src/internal/unusable.ts"

// A client calling the fake ComfyUI in-process; the fake keeps the files it is sent.
const Env = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(FakeComfy.layer),
  Layer.provideMerge(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, TestConsole.layer))
)

const stderrLines = Effect.map(TestConsole.errorLines, (lines) =>
  Array.filter(lines, (line) => Predicate.isString(line))
)

// Puts a file in one of the fake's folders, where the node that made it would have.
const store = (file: ComfySchema.ImageRef, bytes: Uint8Array) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
    comfy("UploadImage", {
      image: bytes,
      filename: file.filename,
      subfolder: file.subfolder,
      type: file.type,
      overwrite: true
    })
  )

const portrait: ComfySchema.ImageRef = { filename: "fox_00001_.png", subfolder: "portraits", type: "output" }
const sameName: ComfySchema.ImageRef = { filename: "fox_00001_.png", subfolder: "", type: "output" }
const clip: ComfySchema.ImageRef = { filename: "fox_00001_.mp4", subfolder: "video", type: "output" }
const sound: ComfySchema.ImageRef = { filename: "fox_00001_.flac", subfolder: "audio", type: "output" }
const combined: ComfySchema.ImageRef = { filename: "AnimateDiff_00001.mp4", subfolder: "", type: "output" }
const model: ComfySchema.ImageRef = { filename: "fox_00001_.glb", subfolder: "3d", type: "output" }
const preview: ComfySchema.ImageRef = { filename: "ComfyUI_temp_abcde_00001_.png", subfolder: "", type: "temp" }

layer(Env, { buildPerTest: true })("saveFiles", (it) => {
  it.effect("saves the files of every kind the prompt saved, in their subfolders, and no preview", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const kept = [portrait, sameName, clip, sound, combined, model]
      yield* Effect.forEach([...kept, preview], (file, index) => store(file, new Uint8Array([index])))
      const directory = yield* fs.makeTempDirectoryScoped()
      // As ComfyUI reports them (comfy_api's _ui.py): SaveImage's images,
      // SaveVideo's under images too, SaveAudio's audio, a 3D model, a
      // preview, and text; and VideoHelperSuite's video under gifs.
      yield* saveFiles(directory, {
        "9": { images: [portrait, sameName] },
        "10": { images: [clip], animated: [true] },
        "11": { audio: [sound] },
        "12": { gifs: [{ ...combined, format: "video/h264-mp4", frame_rate: 8 }] },
        "13": { "3d": [model] },
        "14": { images: [preview], animated: [false] },
        "15": { text: ["a fox"] }
      })
      const saved = Array.map(kept, (file) => path.join(directory, file.subfolder, file.filename))
      assert.deepStrictEqual(
        yield* Effect.forEach(saved, (file) => fs.readFile(file)),
        Array.map(kept, (_, index) => new Uint8Array([index]))
      )
      assert.deepStrictEqual(
        yield* stderrLines,
        Array.map(saved, (file) => `saved ${file}`)
      )
      assert.isFalse(yield* fs.exists(path.join(directory, preview.filename)))
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a file already there under the same name, and saves another beside it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const outputs = { "9": { images: [portrait] } }
      const saved = (name: string) => path.join(directory, "portraits", name)
      // One ComfyUI after another that each number from 1, and the last one's answer again from its cache.
      for (const picture of [1, 2, 3, 3]) {
        yield* store(portrait, new Uint8Array([picture]))
        yield* saveFiles(directory, outputs)
      }
      const names = ["fox_00001_.png", "fox_00001_ (2).png", "fox_00001_ (3).png"]
      assert.deepStrictEqual(
        Array.sort(yield* fs.readDirectory(saved("")), Order.String),
        Array.sort(names, Order.String)
      )
      assert.deepStrictEqual(yield* Effect.forEach(names, (name) => fs.readFile(saved(name))), [
        new Uint8Array([1]),
        new Uint8Array([2]),
        new Uint8Array([3])
      ])
      assert.deepStrictEqual(
        yield* stderrLines,
        Array.map([...names, "fox_00001_ (3).png"], (name) => `saved ${saved(name)}`)
      )
    }).pipe(Effect.scoped)
  )

  it.effect("saves nothing when a file would not stay inside the directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs.makeTempDirectoryScoped()
      const unsafe: ReadonlyArray<ComfySchema.ImageRef> = [
        { filename: "fox.png", subfolder: "..", type: "output" },
        { filename: "fox.png", subfolder: "portraits/../..", type: "output" },
        { filename: "fox.png", subfolder: "..\\portraits", type: "output" },
        { filename: "fox.png", subfolder: "/etc", type: "output" },
        { filename: "fox.png", subfolder: "\\\\server\\share", type: "output" },
        { filename: "fox.png", subfolder: "/", type: "output" },
        { filename: "fox.png", subfolder: "a//b", type: "output" },
        { filename: "fox.png", subfolder: "portraits/", type: "output" },
        { filename: "fox.png", subfolder: "C:", type: "output" },
        { filename: "C:evil.png", subfolder: "", type: "output" },
        { filename: ".", subfolder: "", type: "output" },
        { filename: "fox.png", subfolder: ".", type: "output" },
        { filename: "fox\0.png", subfolder: "", type: "output" },
        { filename: "fox.png", subfolder: "a\0b", type: "output" },
        { filename: "..", subfolder: "portraits", type: "output" },
        { filename: "../fox.png", subfolder: "", type: "output" },
        { filename: "", subfolder: "portraits", type: "output" }
      ]
      for (const file of unsafe) {
        // The file the fake has comes first, so saving it before the check would show.
        const error = yield* Effect.flip(saveFiles(directory, { "9": { images: [FakeComfy.outputImage, file] } }))
        assert.instanceOf(error, UnsafeOutputPath)
        assert.deepStrictEqual(error.file, file)
      }
      assert.deepStrictEqual(yield* fs.readDirectory(directory), [])
    }).pipe(Effect.scoped)
  )

  it.effect("says so when the prompt saved no file, only a preview", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs.makeTempDirectoryScoped()
      yield* saveFiles(directory, { "14": { images: [preview], animated: [false] }, "15": { text: ["a fox"] } })
      assert.deepStrictEqual(yield* stderrLines, [nothingSaved(directory)])
      assert.deepStrictEqual(yield* fs.readDirectory(directory), [])
    }).pipe(Effect.scoped)
  )

  it.effect("fails as GetImage when ComfyUI does not have a file it reported", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs.makeTempDirectoryScoped()
      const error = yield* Effect.flip(saveFiles(directory, { "9": { images: [portrait] } }))
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.strictEqual(error.tag, "GetImage")
    }).pipe(Effect.scoped)
  )

  it.effect("names the file or the folder in it that can't be used", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs.makeTempDirectoryScoped()
      const picture = `${directory}/${FakeComfy.outputImage.filename}`
      yield* fs.makeDirectory(picture)
      const error = yield* Effect.flip(saveFiles(directory, { "9": { images: [FakeComfy.outputImage] } }))
      assert.instanceOf(error, Unusable)
      assert.strictEqual(error.message, `${picture}: This is not a file`)
    }).pipe(Effect.scoped)
  )
})
