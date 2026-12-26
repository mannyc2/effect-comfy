/** The key of a folder: one for all its records, which nothing replaces, and none that others can read. */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Layer, Path, PlatformError, String } from "effect"
import { RunRecords } from "../../src/records/index.ts"
import { directory, files, Folder, keyFile, pathOf, provideNew, readFile, writeFile } from "./recording.ts"
import { begun, idAt } from "./runs.ts"

// The key's id, and the mark of a text: what one key gives, and no other.
const marked = Effect.gen(function* () {
  const { id, mark } = yield* (yield* RunRecords.RunRecords).marker
  return [id, yield* mark("a cat")] as const
})

const theirs = String.repeat("ab", 32)
const isKey = (text: string) => /^[0-9a-f]{64}$/.test(text)

const mode = (path: string) =>
  Effect.gen(function* () {
    const info = yield* (yield* FileSystem.FileSystem).stat(path)
    return (info.mode & 0o777).toString(8)
  })

/** The records of the test's folder, through a file system that differs in `changes`. */
const through = (changes: (fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      return RunRecords.layerWith({ directory: yield* directory }).pipe(
        Layer.provide(Layer.merge(Layer.succeed(FileSystem.FileSystem, { ...fs, ...changes(fs) }), Path.layer))
      )
    })
  )

layer(Folder, { buildPerTest: true })("the marks of a folder", (it) => {
  it.effect("are the same for the same text, in every program that uses the folder", () =>
    Effect.gen(function* () {
      const [id, mark] = yield* marked
      assert.match(id, /^[0-9a-f]{8}$/)
      assert.match(mark, /^~[0-9a-f]{12}$/)
      const again = yield* provideNew(marked, RunRecords.layerWith({ directory: yield* directory }))
      assert.deepStrictEqual(again, [id, mark])
      const { mark: markOf } = yield* (yield* RunRecords.RunRecords).marker
      assert.notStrictEqual(yield* markOf("a dog"), mark)
    })
  )

  it.effect("are others in another folder", () =>
    Effect.gen(function* () {
      const [id, mark] = yield* marked
      const [otherId, other] = yield* provideNew(marked, Folder)
      assert.notStrictEqual(otherId, id)
      assert.notStrictEqual(other, mark)
    })
  )
})

layer(Folder, { buildPerTest: true })("the key of a folder", (it) => {
  it.effect("and its records can be read by their owner alone", () =>
    Effect.gen(function* () {
      const at = `${yield* directory}/new`
      const records = RunRecords.RunRecords
      const New = RunRecords.layerWith({ directory: at })
      yield* provideNew(
        Effect.andThen(
          marked,
          Effect.flatMap(records, ({ save }) => save(begun(idAt(1))))
        ),
        New
      )
      const names = yield* provideNew(files, New)
      assert.sameMembers(names, [keyFile, `${idAt(1)}.json`])
      assert.deepStrictEqual(yield* Effect.forEach(names, (name) => mode(`${at}/${name}`)), ["600", "600"])
      assert.strictEqual(yield* mode(at), "700")
    })
  )

  it.effect.each<readonly [name: string, text: string]>([
    ["is used as it is", theirs],
    ["may end in a new line", `${theirs}\n`]
  ])("%s", ([, text]) =>
    Effect.gen(function* () {
      yield* writeFile(keyFile, text)
      const found = yield* marked
      yield* writeFile(keyFile, theirs)
      assert.deepStrictEqual(yield* marked, found)
      assert.deepStrictEqual(yield* files, [keyFile])
    })
  )

  it.effect.each<readonly [name: string, text: string]>([
    ["holds something else", "not a key of ours"],
    ["is of another length", String.repeat("ab", 16)]
  ])("is left alone when its file %s, and one that is used once takes its place", ([, text]) =>
    Effect.gen(function* () {
      yield* writeFile(keyFile, text)
      assert.notDeepEqual(yield* marked, yield* marked)
      assert.strictEqual(yield* readFile(keyFile), text)
      assert.deepStrictEqual(yield* files, [keyFile])
    })
  )

  it.effect("is made anew when a full disk left it empty", () =>
    Effect.gen(function* () {
      yield* writeFile(keyFile, "")
      assert.deepStrictEqual(yield* marked, yield* marked)
      assert.isTrue(isKey(yield* readFile(keyFile)))
      assert.deepStrictEqual(yield* files, [keyFile])
    })
  )

  it.effect("is the one that another program made at the same time", () =>
    Effect.gen(function* () {
      const file = yield* pathOf(keyFile)
      // Theirs is there once this one, which found none, writes its own.
      const Late = through((fs) => ({
        writeFileString: (path, text, options) =>
          Effect.andThen(fs.writeFileString(file, theirs), fs.writeFileString(path, text, options))
      }))
      const made = yield* provideNew(marked, Late)
      assert.strictEqual(yield* readFile(keyFile), theirs)
      assert.deepStrictEqual(yield* marked, made)
      assert.deepStrictEqual(yield* files, [keyFile])
    })
  )

  it.effect("is kept in a file system without links too", () =>
    Effect.gen(function* () {
      const unsupported = PlatformError.systemError({ _tag: "Unknown", module: "FileSystem", method: "link" })
      const made = yield* provideNew(
        marked,
        through(() => ({ link: () => Effect.fail(unsupported) }))
      )
      assert.deepStrictEqual(yield* marked, made)
      assert.deepStrictEqual(yield* files, [keyFile])
    })
  )
})

layer(NodeServices.layer)("a key without a folder", (it) => {
  it.effect("is used once", () =>
    Effect.gen(function* () {
      const file = yield* (yield* FileSystem.FileSystem).makeTempFileScoped()
      const twice = Effect.all([marked, marked])
      const [one, other] = yield* provideNew(
        twice,
        RunRecords.layerWith({ directory: file }).pipe(Layer.provide(NodeServices.layer))
      )
      assert.lengthOf(Array.dedupe([...one, ...other]), 4)
    })
  )
})
