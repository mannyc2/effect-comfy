/** A project that holds generated code, as a user's does, and the repository's own tools run on it. */
import { Effect, FileSystem, Path, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))
const decodeSettings = Schema.decodeEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

const fromHere = (relative: string) =>
  Effect.flatMap(Path.Path, (path) => Effect.orDie(path.fromFileUrl(new URL(relative, import.meta.url))))

/** The module of `Graph`, for generated code to import by its path. */
export const graphPath = fromHere("../../src/graph/index.ts")

/** What a tool gives that finds nothing wrong. */
export const nothingWrong = { exitCode: ChildProcessSpawner.ExitCode(0), output: "" }

/**
 * An empty project in a directory of its own, which goes with the scope.
 * `compile` checks its files under the repository's settings, which are as
 * strict as a user's can be (`exactOptionalPropertyTypes`, `noUnusedLocals`), and
 * `checkFormat` whether the repository's formatter would leave those in `folder`
 * as they are. `format` has it format them, on lines of `width` columns.
 */
export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fromHere("../../../../")
  const directory = yield* fs.makeTempDirectoryScoped()
  const write = (name: string, text: string) => {
    const file = path.join(directory, name)
    return Effect.as(
      Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFileString(file, text)),
      file
    )
  }
  const run = Effect.fnUntraced(function* (tool: string, args: ReadonlyArray<string>) {
    const command = ChildProcess.make(path.join(root, "node_modules", ".bin", tool), args, {
      cwd: directory,
      forceKillAfter: "5 seconds"
    })
    const handle = yield* spawner.spawn(command)
    const output = yield* Stream.mkString(Stream.decodeText(handle.all))
    return { exitCode: yield* handle.exitCode, output }
  }, Effect.scoped)

  const settings = yield* encodeJson({
    extends: path.join(root, "tsconfig.base.json"),
    // Checked, not built, from files inside the repository and outside it.
    compilerOptions: {
      composite: false,
      declaration: false,
      declarationMap: false,
      incremental: false,
      noEmit: true,
      rootDir: "/",
      allowImportingTsExtensions: true,
      rewriteRelativeImportExtensions: false,
      types: [],
      plugins: []
    },
    include: ["**/*.ts"]
  })
  const format = Effect.fnUntraced(function* (folder: string, width: number) {
    const own = yield* Effect.flatMap(fs.readFileString(path.join(root, ".oxfmtrc.json")), (text) =>
      decodeSettings(text)
    )
    const config = yield* encodeJson({ ...own, printWidth: width })
    return yield* run("oxfmt", ["--config", yield* write("oxfmtrc.json", config), folder])
  })

  yield* write("package.json", '{ "type": "module" }')
  yield* write("tsconfig.json", settings)
  return {
    write,
    compile: run("tsc", ["--project", "tsconfig.json", "--pretty", "false"]),
    checkFormat: (folder: string) => run("oxfmt", ["--config", path.join(root, ".oxfmtrc.json"), "--check", folder]),
    format
  }
})
