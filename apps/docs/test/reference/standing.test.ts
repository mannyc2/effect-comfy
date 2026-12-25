import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { recordedVersions } from "../../scripts/recordings.ts"
import { standing } from "../../src/reference/standing.ts"

const folders = FileSystem.layerNoop({
  readDirectory: () => Effect.succeed(["0.100.0", "0.46.4", "0.48.0", "0.48.0-assets"])
})

layer(folders)("what the library is tested with", (it) => {
  it.effect("is each version once, the oldest first", () =>
    Effect.gen(function* () {
      const comfys = yield* recordedVersions
      assert.deepStrictEqual(comfys, ["0.46.4", "0.48.0", "0.100.0"])
      assert.include(standing({ version: "0.0.7", comfys }), "ComfyUI 0.46.4, 0.48.0 and 0.100.0.")
    })
  )
})
