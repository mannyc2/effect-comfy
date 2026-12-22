import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Order, Path, PlatformError, Record, Ref, Schema, String } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import { objectInfo } from "../../src/testing/Samples.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const specs = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(objectInfo).pipe(
  Effect.map((definitions) => NodeSpec.fromObjectInfo(definitions)),
  Effect.orDie
)

// A file in a new temporary directory, which goes when the test ends.
const tempFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()
  return { directory, file: path.join(directory, "nodes.ts") }
})

// A file system of one file, which counts how many times it is written.
const counting = (initial: string) =>
  Effect.gen(function* () {
    const text = yield* Ref.make(initial)
    const writes = yield* Ref.make(0)
    const fs = FileSystem.makeNoop({
      readFileString: () => Ref.get(text),
      writeFileString: (_, written) =>
        Effect.andThen(
          Ref.set(text, written),
          Ref.update(writes, (n) => n + 1)
        ),
      rename: () => Effect.void
    })
    return { fs, text, writes }
  })

layer(NodeServices.layer)("NodeCodegen.sync and check", (it) => {
  it.effect("writes a module that is not there, then leaves it alone while it holds the same", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const all = yield* specs
      const { file } = yield* tempFile
      const options = { comfyui: "0.46.4", importFrom: "@me/graph" }
      assert.isTrue(yield* NodeCodegen.sync(file, all, options))
      assert.strictEqual(yield* fs.readFileString(file), NodeCodegen.generate(all, options).source)
      assert.isFalse(yield* NodeCodegen.sync(file, all, options))
      // Another version or import is another file.
      assert.isTrue(yield* NodeCodegen.sync(file, all))
      assert.strictEqual(yield* fs.readFileString(file), NodeCodegen.generate(all).source)
    }).pipe(Effect.scoped)
  )

  it.effect("does not write a file that holds the module already, and writes one a formatter changed", () =>
    Effect.gen(function* () {
      const all = yield* specs
      const { source } = NodeCodegen.generate(all)
      const disk = yield* counting(source)
      const sync = NodeCodegen.sync("nodes.ts", all).pipe(Effect.provideService(FileSystem.FileSystem, disk.fs))
      assert.isFalse(yield* sync)
      assert.strictEqual(yield* Ref.get(disk.writes), 0)

      yield* Ref.set(disk.text, String.replaceAll(source, '"', "'"))
      assert.isTrue(yield* sync)
      assert.strictEqual(yield* Ref.get(disk.text), source)
      assert.strictEqual(yield* Ref.get(disk.writes), 1)
    })
  )

  it.effect("replaces the file a link names, and leaves the old one whole when the new one cannot take its place", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const all = yield* specs
      const { directory, file } = yield* tempFile
      const link = path.join(directory, "link.ts")
      yield* fs.writeFileString(file, "old")
      yield* fs.symlink(file, link)

      const stuck = FileSystem.make({
        ...fs,
        rename: (from) =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "rename",
              pathOrDescriptor: from
            })
          )
      })
      yield* Effect.flip(NodeCodegen.sync(link, all).pipe(Effect.provideService(FileSystem.FileSystem, stuck)))
      assert.strictEqual(yield* fs.readFileString(file), "old")

      assert.isTrue(yield* NodeCodegen.sync(link, all))
      assert.strictEqual(yield* fs.readFileString(file), NodeCodegen.generate(all).source)
      assert.strictEqual(yield* fs.readLink(link), file)
      // Neither the write that failed nor the one that did not leaves its file behind.
      assert.deepStrictEqual(Array.sort(yield* fs.readDirectory(directory), Order.String), ["link.ts", "nodes.ts"])
    }).pipe(Effect.scoped)
  )

  it.effect("fails when the file cannot be read for another reason than not being there", () =>
    Effect.gen(function* () {
      const { directory } = yield* tempFile
      const error = yield* Effect.flip(NodeCodegen.sync(directory, yield* specs))
      assert.instanceOf(error, PlatformError.PlatformError)
    }).pipe(Effect.scoped)
  )

  it.effect("passes a module that matches, however it was formatted, or which ComfyUI it names", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const all = yield* specs
      const { file } = yield* tempFile
      yield* NodeCodegen.sync(file, all, { comfyui: "0.46.4", importFrom: "@me/graph" })
      yield* NodeCodegen.check(file, all)
      yield* fs.writeFileString(file, String.replaceAll(yield* fs.readFileString(file), '"', "'"))
      yield* NodeCodegen.check(file, all)
    }).pipe(Effect.scoped)
  )

  it.effect("fails with the classes that changed, are new or are gone", () =>
    Effect.gen(function* () {
      const all = yield* specs
      const { file } = yield* tempFile
      yield* NodeCodegen.sync(file, Record.remove(all, "LoadImage"))
      const changed = Record.map(all, (spec, name) =>
        name === "KSampler" ? { ...spec, displayName: "Sampler" } : spec
      )
      const error = yield* Effect.flip(NodeCodegen.check(file, Record.remove(changed, "SaveImage")))
      assert.instanceOf(error, NodeCodegen.Outdated)
      assert.deepStrictEqual(
        { file: error.file, changed: error.changed, added: error.added, removed: error.removed },
        { file, changed: ["KSampler"], added: ["LoadImage"], removed: ["SaveImage"] }
      )
    }).pipe(Effect.scoped)
  )

  it.effect("says when a file holds no hashes it can read, and fails when there is none", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const all = yield* specs
      const { file } = yield* tempFile
      const missing = yield* Effect.flip(NodeCodegen.check(file, all))
      assert.instanceOf(missing, PlatformError.PlatformError)
      yield* fs.writeFileString(file, "export const KSampler = 1\n")
      assert.deepStrictEqual(yield* Effect.flip(NodeCodegen.check(file, all)), new NodeCodegen.Unreadable({ file }))
    }).pipe(Effect.scoped)
  )
})
