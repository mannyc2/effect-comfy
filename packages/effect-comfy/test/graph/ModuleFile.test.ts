/** The file `comfy codegen` keeps a module in: written when it changes (`sync`), or only checked (`check`). */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Order, Path, PlatformError, Record, Ref, String } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { classesOf } from "../classes.ts"

const specs = classesOf(Samples.objectInfo)

// Where a module goes, in a directory of its own that goes when the test ends.
const place = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()
  return { all: yield* specs, directory, file: path.join(directory, "nodes.ts"), fs, path }
})

const failing = (method: string) =>
  Effect.fail(PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method }))

layer(NodeServices.layer)("NodeCodegen.sync", (it) => {
  it.effect("writes the module where there is none, and again only when it would be another", () =>
    Effect.gen(function* () {
      const { all, file, fs } = yield* place
      // Each write is of a file beside it, which then takes its place.
      const writes = yield* Ref.make(0)
      const counting = FileSystem.make({
        ...fs,
        rename: (from, to) =>
          Effect.andThen(
            Ref.update(writes, (count) => count + 1),
            fs.rename(from, to)
          )
      })
      const options = { comfyui: "0.46.4", importFrom: "@me/graph" }
      const steps: ReadonlyArray<readonly [options: NodeCodegen.Options | undefined, wrote: boolean]> = [
        [options, true],
        [options, false],
        [{ ...options, comfyui: "0.48.0" }, true],
        [undefined, true],
        [undefined, false]
      ]
      for (const [given, wrote] of steps) {
        const before = yield* Ref.get(writes)
        const synced = NodeCodegen.sync(file, all, given)
        assert.strictEqual(yield* Effect.provideService(synced, FileSystem.FileSystem, counting), wrote)
        assert.strictEqual((yield* Ref.get(writes)) - before, wrote ? 1 : 0)
        assert.strictEqual(yield* fs.readFileString(file), NodeCodegen.generate(all, given).source)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("writes one that a formatter changed again", () =>
    Effect.gen(function* () {
      const { all, file, fs } = yield* place
      const { source } = NodeCodegen.generate(all)
      yield* fs.writeFileString(file, String.replaceAll(source, '"', "'"))
      assert.isTrue(yield* NodeCodegen.sync(file, all))
      assert.strictEqual(yield* fs.readFileString(file), source)
    }).pipe(Effect.scoped)
  )

  it.effect("replaces the file that a link names, and keeps the old one when the new one cannot take its place", () =>
    Effect.gen(function* () {
      const { all, directory, file, fs, path } = yield* place
      const link = path.join(directory, "link.ts")
      yield* fs.writeFileString(file, "old")
      yield* fs.symlink(file, link)

      const stuck = FileSystem.make({ ...fs, rename: () => failing("rename") })
      const error = yield* Effect.flip(Effect.provideService(NodeCodegen.sync(link, all), FileSystem.FileSystem, stuck))
      assert.strictEqual(error.reason.method, "rename")
      assert.strictEqual(yield* fs.readFileString(file), "old")

      assert.isTrue(yield* NodeCodegen.sync(link, all))
      assert.strictEqual(yield* fs.readFileString(file), NodeCodegen.generate(all).source)
      assert.strictEqual(yield* fs.readLink(link), file)
      // Neither the write that failed nor the other leaves a file of its own.
      assert.deepStrictEqual(Array.sort(yield* fs.readDirectory(directory), Order.String), ["link.ts", "nodes.ts"])
    }).pipe(Effect.scoped)
  )

  it.effect("fails when what is there is no file it can read", () =>
    Effect.gen(function* () {
      const { all, directory } = yield* place
      assert.instanceOf(yield* Effect.flip(NodeCodegen.sync(directory, all)), PlatformError.PlatformError)
    }).pipe(Effect.scoped)
  )
})

layer(NodeServices.layer)("NodeCodegen.check", (it) => {
  it.effect("passes a module of the same classes, whatever its format, its import and the ComfyUI it names", () =>
    Effect.gen(function* () {
      const { all, file, fs } = yield* place
      yield* NodeCodegen.sync(file, all, { comfyui: "0.46.4", importFrom: "@me/graph" })
      assert.isUndefined(yield* NodeCodegen.check(file, all))
      yield* fs.writeFileString(file, String.replaceAll(yield* fs.readFileString(file), '"', "'"))
      assert.isUndefined(yield* NodeCodegen.check(file, all))
    }).pipe(Effect.scoped)
  )

  it.effect("fails with the classes that changed, are new or are gone", () =>
    Effect.gen(function* () {
      const { all, file } = yield* place
      yield* NodeCodegen.sync(file, Record.remove(all, "LoadImage"))
      const now = Record.map(Record.remove(all, "SaveImage"), (spec, name) =>
        name === "KSampler" ? { ...spec, displayName: "Sampler" } : spec
      )
      assert.deepStrictEqual(
        yield* Effect.flip(NodeCodegen.check(file, now)),
        new NodeCodegen.Outdated({ file, changed: ["KSampler"], added: ["LoadImage"], removed: ["SaveImage"] })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("fails when there is no file, and names one that holds no hashes", () =>
    Effect.gen(function* () {
      const { all, file, fs } = yield* place
      assert.instanceOf(yield* Effect.flip(NodeCodegen.check(file, all)), PlatformError.PlatformError)
      yield* fs.writeFileString(file, "export const KSampler = 1\n")
      const error = yield* Effect.flip(NodeCodegen.check(file, all))
      assert.deepStrictEqual(error, new NodeCodegen.Unreadable({ file }))
      assert.strictEqual(error.message, `cannot find the hashes in ${file}; generate it again`)
    }).pipe(Effect.scoped)
  )
})
