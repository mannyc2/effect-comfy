/** Cassettes kept in files. */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, Exit, FileSystem, Layer, Path, PlatformError, String } from "effect"
import { Cassette, FakeComfy } from "../../../src/testing/index.ts"
import { answered, call, listModels, recordedCalls, within } from "./calls.ts"

const models = call((comfy) => comfy("ListModels", { folder: "embeddings" }))
const cassette: Cassette.Cassette = { calls: [listModels("embeddings", answered(["easynegative.safetensors"]))] }
const text = `{
  "calls": [
    {
      "procedure": "ListModels",
      "payload": {
        "folder": "embeddings"
      },
      "end": {
        "_tag": "Succeeded",
        "value": [
          "easynegative.safetensors"
        ],
        "at": 0
      }
    }
  ]
}
`

const inFolder = (...names: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    return path.join(yield* fs.makeTempDirectoryScoped(), ...names)
  })

const recordTo = (file: string) => Cassette.layerRecordFile(file).pipe(Layer.provide(FakeComfy.layerClient))

layer(NodeServices.layer)("A cassette in a file", (it) => {
  it.effect("is JSON with two spaces to a level, which `read` and a replay take", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* inFolder("calls.json")
      yield* Cassette.write(file, cassette)
      assert.strictEqual(yield* fs.readFileString(file), text)
      assert.deepStrictEqual(yield* Cassette.read(file), cassette)
      assert.deepStrictEqual(yield* within(models, Cassette.layerReplayFile(file)), ["easynegative.safetensors"])
    })
  )

  it.effect("is written once its recording is over, and holds what it held until then", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* inFolder("calls.json")
      yield* fs.writeFileString(file, "an earlier recording")
      const during = yield* Effect.scoped(
        within(Effect.all([models, recordedCalls, fs.readFileString(file)]), recordTo(file))
      )
      assert.deepStrictEqual(during, [["easynegative.safetensors"], cassette.calls, "an earlier recording"])
      assert.strictEqual(yield* fs.readFileString(file), text)
    })
  )

  it.effect("that cannot be written is a defect before the first call", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(Layer.build(recordTo(yield* inFolder("missing", "calls.json"))))
      assert.isTrue(Exit.hasDies(exit))
    })
  )

  it.effect.each<readonly [how: string, content: string]>([
    ["is no JSON", "not json"],
    ["holds no cassette", '{ "calls": [{ "procedure": "ListModels" }] }']
  ])("is refused by name when it %s", ([, content]) =>
    Effect.gen(function* () {
      const file = yield* inFolder("calls.json")
      yield* FileSystem.FileSystem.pipe(Effect.flatMap((fs) => fs.writeFileString(file, content)))
      const refused = yield* Effect.flip(Cassette.read(file))
      assert.instanceOf(refused, Cassette.InvalidCassette)
      assert.isTrue(String.startsWith(refused.message, `${file}: `))
    })
  )

  it.effect("that is missing fails as any file does", () =>
    Effect.gen(function* () {
      const missing = yield* Effect.flip(Cassette.read(yield* inFolder("missing.json")))
      assert.instanceOf(missing, PlatformError.PlatformError)
    })
  )
})
