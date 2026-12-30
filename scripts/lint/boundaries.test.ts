/**
 * The import boundaries of `effect-comfy/eval` in `.oxlintrc.json`: oxlint, with the repo's own rules on imports, over
 * files that break them.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Path, Record, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

const RULE = "no-restricted-imports"

const Config = Schema.fromJsonString(
  Schema.Struct({
    overrides: Schema.Array(
      Schema.Struct({ files: Schema.Array(Schema.String), rules: Schema.Record(Schema.String, Schema.Unknown) })
    )
  })
)

const Report = Schema.fromJsonString(
  Schema.Struct({ diagnostics: Schema.Array(Schema.Struct({ filename: Schema.String })) })
)

const src = "packages/effect-comfy/src"

const refused = [
  [`${src}/ComfyThing.ts`, "./eval/index.ts"],
  [`${src}/internal/thing.ts`, "../eval/index.ts"],
  [`${src}/workflow/Thing.ts`, "../eval/index.ts"],
  [`${src}/graph/Thing.ts`, "../eval/index.ts"],
  [`${src}/pool/Thing.ts`, "../eval/index.ts"],
  [`${src}/host/Thing.ts`, "../eval/index.ts"],
  [`${src}/cli/Thing.ts`, "../eval/index.ts"],
  [`${src}/mcp/Thing.ts`, "../eval/index.ts"],
  [`${src}/skills/Thing.ts`, "../eval/index.ts"],
  [`${src}/testing/Thing.ts`, "../eval/index.ts"],
  [`${src}/eval/Path.ts`, "../ComfyClient.ts"],
  [`${src}/eval/Name.ts`, "effect-comfy"],
  [`${src}/eval/Subpath.ts`, "effect-comfy/workflow"],
  [`${src}/eval/internal/path.ts`, "../../ComfyClient.ts"],
  [`${src}/eval/internal/name.ts`, "effect-comfy"]
] as const

const allowed = [
  [`${src}/eval/ComfyEval.ts`, "../ComfyClient.ts"],
  [`${src}/eval/Step.ts`, "./Artifact.ts"],
  [`${src}/eval/internal/failure.ts`, "../EvalError.ts"],
  [`${src}/testing/FakeThing.ts`, "../ComfySchema.ts"]
] as const

layer(NodeServices.layer)("the boundaries of eval", (it) => {
  it.effect(
    "refuse what the rest of the library may not import, by path or by name",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(".")
        const { overrides } = yield* Schema.decodeEffect(Config)(yield* fs.readFileString(".oxlintrc.json"))
        // A folder laid out as the repo is, with the rules on imports alone: the others need the repo's plugins and types.
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "effect-comfy-boundaries-" })
        const rules = Array.filter(overrides, (override) => Record.has(override.rules, RULE))
        yield* fs.writeFileString(
          path.join(dir, ".oxlintrc.json"),
          yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
            overrides: Array.map(rules, ({ files, rules: all }) => ({ files, rules: { [RULE]: all[RULE] } }))
          })
        )
        yield* Effect.forEach([...refused, ...allowed], ([file, from]) =>
          Effect.andThen(
            fs.makeDirectory(path.dirname(path.join(dir, file)), { recursive: true }),
            fs.writeFileString(path.join(dir, file), `import { thing } from "${from}"\nexport const used = thing\n`)
          )
        )
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const oxlint = path.join(root, "node_modules", ".bin", "oxlint")
        const handle = yield* spawner.spawn(
          ChildProcess.make(oxlint, ["--format", "json", "packages"], { cwd: dir, forceKillAfter: "5 seconds" })
        )
        const { diagnostics } = yield* Schema.decodeEffect(Report)(
          yield* Stream.mkString(Stream.decodeText(handle.stdout))
        )
        const found = Array.dedupe(Array.map(diagnostics, ({ filename }) => filename))
        assert.sameMembers(
          found,
          Array.map(refused, ([file]) => file)
        )
      }).pipe(Effect.scoped),
    // oxlint starts a process of its own, which a busy machine keeps waiting.
    30_000
  )
})
