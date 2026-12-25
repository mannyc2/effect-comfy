import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, FileSystem, HashMap, Layer, type Path, Predicate, Stream } from "effect"

import { Disk, layerFiles, type Written } from "../../src/program/files.ts"

const bytesOf = (text: string) => new TextEncoder().encode(text)
const big = Uint8Array.from({ length: 150_000 }, (_, index) => index % 251)

/** Runs a program that finds two files, and gives it all that is written. */
const withFiles = Effect.fnUntraced(function* <A, E>(
  program: (told: ReadonlyArray<Written>) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>
) {
  const told: Array<Written> = []
  const disk = Disk.of({
    given: HashMap.make(["boat.json", bytesOf("{}")], ["in/big.png", big]),
    onWrite: (written) => Effect.sync(() => void told.push(written))
  })
  const files = yield* Layer.build(Layer.provide(layerFiles, Layer.succeed(Disk, disk)))
  return yield* Effect.provideContext(program(told), files)
}, Effect.scoped)

describe("the files of a program in the page", () => {
  it.effect("are there from the start, by any way to write their path", () =>
    withFiles(() =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        assert.strictEqual(yield* fs.readFileString("boat.json"), "{}")
        assert.strictEqual(yield* fs.readFileString("./in/../boat.json"), "{}")
        assert.isTrue(yield* fs.exists("in/big.png"))
        assert.isFalse(yield* fs.exists("in/small.png"))
        assert.deepStrictEqual(yield* fs.readDirectory("."), ["boat.json", "in"])
        assert.deepStrictEqual(yield* fs.readDirectory("in"), ["big.png"])
      })
    )
  )

  it.effect("fail as Node's do when there is none", () =>
    withFiles(() =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const error = yield* Effect.flip(fs.readFile("fox.png"))
        assert.isTrue(Predicate.isTagged(error.reason, "NotFound"))
        assert.include(error.message, "fox.png")
        const streamed = yield* Effect.flip(Stream.runDrain(fs.stream("fox.png")))
        assert.isTrue(Predicate.isTagged(streamed.reason, "NotFound"))
      })
    )
  )

  it.effect("hold what was written, and tell it with the line that did", () =>
    withFiles((told) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.writeFileString("@line 4 ./out/a.txt", "one")
        yield* fs.writeFile("out/a.txt", bytesOf("two"))
        assert.strictEqual(yield* fs.readFileString("out/a.txt"), "two")
        assert.deepStrictEqual(told, [
          { path: "out/a.txt", bytes: bytesOf("one"), line: 4 },
          { path: "out/a.txt", bytes: bytesOf("two"), line: undefined }
        ])
        yield* fs.remove("out/a.txt")
        assert.isFalse(yield* fs.exists("out/a.txt"))
      })
    )
  )

  it.effect("come in pieces when they are streamed, and are written in one", () =>
    withFiles((told) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const pieces = yield* Stream.runCollect(fs.stream("in/big.png"))
        assert.deepStrictEqual(
          Array.map(pieces, ({ length }) => length),
          [65_536, 65_536, 18_928]
        )
        yield* Stream.run(fs.stream("in/big.png"), fs.sink("@line 7 out/big.png"))
        assert.deepStrictEqual(told, [{ path: "out/big.png", bytes: big, line: 7 }])
      })
    )
  )
})
