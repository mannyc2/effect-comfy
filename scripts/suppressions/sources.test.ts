import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Path, Record } from "effect"
import { sourceFiles } from "./sources.ts"

// A repo's files, with the ignorePatterns of this repo's .oxlintrc.json.
const tree = {
  ".oxlintrc.json": '{ "ignorePatterns": ["**/dist/**", "**/node_modules/**", "repos/**"] }',
  "alchemy.run.ts": "",
  "vitest.config.ts": "",
  "README.md": "",
  "scripts/fixtures/Record.ts": "",
  "packages/lib/src/index.ts": "",
  "packages/lib/test/fixtures/nodes.ts": "",
  "packages/lib/test/fixtures/comfyui/0.46.4/object_info.json": "",
  "packages/lib/dist/index.ts": "",
  "packages/lib/node_modules/dep/index.ts": "",
  "node_modules/dep/index.ts": "",
  "repos/effect/index.ts": ""
}

layer(NodeServices.layer)("sourceFiles", (it) => {
  it.effect("lists every .ts file oxlint lints, top-level and fixtures too, with / between folders", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      for (const [file, text] of Record.toEntries(tree)) {
        yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
        yield* fs.writeFileString(path.join(root, file), text)
      }
      assert.deepStrictEqual(yield* sourceFiles(root), [
        "alchemy.run.ts",
        "packages/lib/src/index.ts",
        "packages/lib/test/fixtures/nodes.ts",
        "scripts/fixtures/Record.ts",
        "vitest.config.ts"
      ])
    }).pipe(Effect.scoped)
  )
})
