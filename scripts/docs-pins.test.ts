/**
 * The versions the docs and CI name, checked against the ones the package
 * files pin, and the files the docs name, checked against the repo, so a bump
 * or a move that forgets a doc fails the gate instead of misleading the next
 * reader.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Option, Record, Schema, String } from "effect"

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    peerDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    packageManager: Schema.optional(Schema.String),
    engines: Schema.optional(Schema.Struct({ node: Schema.String }))
  })
)

const read = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.readFileString(path)
})

const manifest = Effect.fnUntraced(function* (path: string) {
  return yield* Schema.decodeEffect(Manifest)(yield* read(path))
})

const matches = (text: string, pattern: RegExp) => Array.fromIterable(String.matchAll(text, pattern))

// The Markdown files a reader sees: the repo's and each package's, and the design notes.
const docs = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const notes = Array.map(
    Array.filter(yield* fs.readDirectory("docs"), (name) => String.endsWith(name, ".md")),
    (name) => `docs/${name}`
  )
  return [
    "AGENTS.md",
    "CONTRIBUTING.md",
    "README.md",
    "packages/effect-comfy/README.md",
    "apps/cli/README.md",
    ...notes
  ]
})

// The files of this repo that a doc names, from the repo's root: those it links
// to on GitHub, and the library's tests, which the notes name by their path in
// the package.
const filesIn = (text: string): ReadonlyArray<string> => [
  ...Array.map(matches(text, /mannyc2\/effect-comfy\/(?:blob|tree)\/main\/([\w./-]+)/g), ([, path = ""]) => path),
  ...Array.map(matches(text, /`(test\/[\w./-]+)`/g), ([, path = ""]) => `packages/effect-comfy/${path}`)
]

layer(NodeServices.layer)("docs", (it) => {
  it.effect("name only files that are there", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const named = yield* Effect.forEach(yield* docs, (doc) =>
        Effect.map(read(doc), (text) => Array.map(filesIn(text), (path) => ({ doc, path })))
      )
      const missing = yield* Effect.filter(Array.flatten(named), ({ path }) =>
        Effect.map(fs.exists(path), (exists) => !exists)
      )
      assert.isAbove(Array.flatten(named).length, 20)
      assert.deepStrictEqual(missing, [])
    })
  )

  it.effect("name the versions the package files pin", () =>
    Effect.gen(function* () {
      const root = yield* manifest("package.json")
      const library = yield* manifest("packages/effect-comfy/package.json")
      const cli = yield* manifest("apps/cli/package.json")
      const pins = root.devDependencies ?? {}
      const effect = Record.get(pins, "effect")
      assert.isTrue(Option.isSome(effect))
      const bun = String.replace(root.packageManager ?? "", "bun@", "")
      const node = String.replace(root.engines?.node ?? "", ">=", "")
      const peer = String.replace(library.peerDependencies?.["effect"] ?? "", "^", "")
      assert.isDefined(root.engines?.node, "engines.node in package.json")
      assert.strictEqual(
        library.engines?.node,
        root.engines?.node,
        "engines.node in packages/effect-comfy/package.json"
      )
      assert.strictEqual(cli.engines?.node, root.engines?.node, "engines.node in apps/cli/package.json")

      // CONTRIBUTING.md's stack table: each backticked tool against its pin.
      const contributing = yield* read("CONTRIBUTING.md")
      const table = String.split(String.split(contributing, "## Stack")[1] ?? "", "\n\n")[1] ?? ""
      const rows = Array.drop(String.split(table, "\n"), 2)
      assert.isAbove(rows.length, 5)
      for (const row of rows) {
        const [, tools = "", versions = ""] = Array.map(String.split(row, "|"), (cell) => String.trim(cell))
        const names = Array.map(matches(tools, /`([^`]+)`/g), (match) => match[1] ?? "")
        const named = String.split(versions, " / ")
        if (tools === "Bun") {
          assert.strictEqual(versions, bun, "Bun in CONTRIBUTING.md")
          continue
        }
        // One version for the row, or one for each tool.
        assert.include([1, names.length], named.length, row)
        Array.forEach(names, (name, index) => {
          assert.strictEqual(named.length === 1 ? named[0] : named[index], pins[name], `${name} in CONTRIBUTING.md`)
        })
      }
      assert.include(contributing, `peer dependency \`^${peer}\``)
      assert.include(contributing, `Node \`>=${String.replace(node, /\.0$/, "")}\``)

      // Every `effect@x.y.z` in the docs, and what they say users need.
      for (const path of yield* docs) {
        const exists = yield* Effect.flatMap(FileSystem.FileSystem, (fs) => fs.exists(path))
        if (!exists) {
          continue
        }
        const text = yield* read(path)
        for (const match of matches(text, /effect@(\d+\.\d+\.\d+)/g)) {
          assert.strictEqual(match[1], Option.getOrUndefined(effect), `${match[0]} in ${path}`)
        }
      }
      assert.include(yield* read("packages/effect-comfy/README.md"), `\`effect\` (${peer} or newer`)
      const readme = yield* read("README.md")
      assert.include(readme, `Bun](https://bun.sh) ${bun} or newer`)
      assert.include(readme, `Node ${String.replace(node, /\.0$/, "")} or newer`)
      // CI runs the tests on the oldest Node the packages support.
      assert.include(yield* read(".github/workflows/ci.yml"), `node-version: ${node}\n`)
      assert.include(contributing, `on Node ${node}, the oldest`)
    })
  )
})
