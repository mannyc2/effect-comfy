import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Layer, Order, Path, PlatformError } from "effect"
import { ComfyClient, ComfyOutputs, type ComfySchema } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"

const Env = Layer.merge(FakeComfy.layerClient, NodeServices.layer)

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
const sound: ComfySchema.ImageRef = { filename: "fox_00001_.flac", subfolder: "audio", type: "output" }
const preview: ComfySchema.ImageRef = { filename: "ComfyUI_temp_abcde_00001_.png", subfolder: "", type: "temp" }

const outputs: ComfySchema.Outputs = {
  "9": { images: [portrait, sameName] },
  "11": { audio: [sound] },
  "14": { images: [preview] },
  "15": { text: ["a fox"] }
}

layer(Env, { buildPerTest: true })("ComfyOutputs.save", (it) => {
  it.effect.each<
    readonly [which: string, filter: ComfySchema.FileFilter | undefined, files: ReadonlyArray<ComfySchema.ImageRef>]
  >([
    ["every file, in the subfolders they have", undefined, [portrait, sameName, sound, preview]],
    ["no preview when asked for what a node saved", { type: "output" }, [portrait, sameName, sound]],
    ["those of one node", { nodeId: "11" }, [sound]],
    ["none when there are none", { nodeId: "15" }, []]
  ])("saves %s", ([, filter, files]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      yield* Effect.forEach([portrait, sameName, sound, preview], (file) =>
        store(file, new TextEncoder().encode(file.subfolder + file.filename))
      )
      const directory = path.join(yield* fs.makeTempDirectoryScoped(), "new")
      const saved = yield* ComfyOutputs.save(outputs, directory, filter)
      assert.deepStrictEqual(
        saved,
        Array.map(files, (file) => path.join(directory, file.subfolder, file.filename))
      )
      assert.deepStrictEqual(
        yield* Effect.forEach(saved, (file) => fs.readFileString(file)),
        Array.map(files, (file) => file.subfolder + file.filename)
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a different file of the same name, and doesn't save the same one twice", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      // One ComfyUI after another that each number from 1, and the last one's answer again from its cache.
      const saved = yield* Effect.forEach([1, 2, 3, 3], (picture) =>
        Effect.andThen(
          store(sameName, new Uint8Array([picture])),
          ComfyOutputs.save({ "9": { images: [sameName] } }, directory)
        )
      )
      const names = ["fox_00001_.png", "fox_00001_ (2).png", "fox_00001_ (3).png"]
      assert.deepStrictEqual(
        Array.flatten(saved),
        Array.map([...names, "fox_00001_ (3).png"], (name) => path.join(directory, name))
      )
      assert.deepStrictEqual(
        Array.sort(yield* fs.readDirectory(directory), Order.String),
        Array.sort(names, Order.String)
      )
      assert.deepStrictEqual(yield* Effect.forEach(names, (name) => fs.readFile(path.join(directory, name))), [
        new Uint8Array([1]),
        new Uint8Array([2]),
        new Uint8Array([3])
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves no half a file when the disk is full, and the next save has the name", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      yield* store(sameName, new Uint8Array([1, 2, 3, 4]))
      const save = ComfyOutputs.save({ "9": { images: [sameName] } }, directory)
      const full = FileSystem.make({
        ...fs,
        writeFile: (file, bytes, options) =>
          Effect.andThen(
            fs.writeFile(file, bytes.subarray(0, 2), options),
            Effect.fail(PlatformError.systemError({ _tag: "Unknown", module: "FileSystem", method: "writeFile" }))
          )
      })
      const error = yield* Effect.flip(Effect.provideService(save, FileSystem.FileSystem, full))
      assert.instanceOf(error, PlatformError.PlatformError)
      assert.deepStrictEqual(yield* fs.readDirectory(directory), [])
      assert.deepStrictEqual(yield* save, [path.join(directory, "fox_00001_.png")])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves a different file alone when it can't open one of its own", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const there = path.join(directory, "fox_00001_.png")
      yield* fs.writeFileString(there, "another fox")
      yield* store(sameName, new Uint8Array([1, 2, 3, 4]))
      const tooManyOpen = FileSystem.make({
        ...fs,
        writeFile: () =>
          Effect.fail(
            PlatformError.systemError({ _tag: "Unknown", module: "FileSystem", method: "writeFile", syscall: "open" })
          )
      })
      const save = ComfyOutputs.save({ "9": { images: [sameName] } }, directory)
      const error = yield* Effect.flip(Effect.provideService(save, FileSystem.FileSystem, tooManyOpen))
      assert.instanceOf(error, PlatformError.PlatformError)
      assert.strictEqual(yield* fs.readFileString(there), "another fox")
    }).pipe(Effect.scoped)
  )

  it.effect.each<readonly [filename: string, subfolder: string]>([
    ["fox.png", ".."],
    ["fox.png", "portraits/../.."],
    ["fox.png", "..\\portraits"],
    ["fox.png", "/etc"],
    ["fox.png", "\\\\server\\share"],
    ["fox.png", "a//b"],
    ["fox.png", "C:"],
    ["fox.png", "."],
    ["fox.png", "a\0b"],
    ["C:evil.png", ""],
    ["../fox.png", ""],
    ["..", "portraits"],
    ["", "portraits"]
  ])("saves nothing when ComfyUI reports %j in %j", ([filename, subfolder]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs.makeTempDirectoryScoped()
      const file: ComfySchema.ImageRef = { filename, subfolder, type: "output" }
      // The file the fake has comes first, so saving it before the check would show.
      const error = yield* Effect.flip(ComfyOutputs.save({ "9": { images: [FakeComfy.outputImage, file] } }, directory))
      assert.instanceOf(error, ComfyOutputs.UnsafeOutputPath)
      assert.deepStrictEqual(error.file, file)
      assert.deepStrictEqual(yield* fs.readDirectory(directory), [])
    }).pipe(Effect.scoped)
  )
})
