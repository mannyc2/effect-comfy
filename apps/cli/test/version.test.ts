import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Path, Schema } from "effect"
import { version } from "../src/internal/version.ts"

const Manifest = Schema.fromJsonString(Schema.Struct({ version: Schema.String }))

layer(NodeServices.layer)("version", (it) => {
  it.effect("is the one in package.json, which npm publishes the binary under", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = yield* path.fromFileUrl(new URL("../package.json", import.meta.url))
      const manifest = yield* Schema.decodeEffect(Manifest)(yield* fs.readFileString(file))
      assert.strictEqual(version, manifest.version, "set apps/cli/src/internal/version.ts to package.json's version")
    })
  )
})
