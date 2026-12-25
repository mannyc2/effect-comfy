/**
 * How `liveTypesMain.ts` starts, in a process of its own.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Bytes, Effect, FileSystem, Option, Path, Stream, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { framed } from "./fakeTypeScript.ts"

const cli = Effect.flatMap(Path.Path, (path) => path.fromFileUrl(new URL("../", import.meta.url)))

const initialize = framed(1, "initialize", { locale: "en", positionEncodings: ["utf-8", "utf-16"] })

const introduction =
  'Content-Length: 90\r\n\r\n{"jsonrpc":"2.0","id":1,"result":{"positionEncoding":"utf-16","diagnosticSource":"comfy"}}'

// What the program in `directory` writes, given `input` in these pieces and nothing after them.
const run = Effect.fnUntraced(function* (directory: string, input: ReadonlyArray<Uint8Array>) {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const program = yield* spawner.spawn(
    ChildProcess.make("node", ["--conditions=@effect-comfy/source", "src/liveTypesMain.ts"], {
      cwd: directory,
      env: { HOME: yield* fs.makeTempDirectoryScoped() },
      extendEnv: true,
      stdin: { stream: Stream.concat(Stream.fromIterable(input), Stream.never) },
      forceKillAfter: "5 seconds"
    })
  )
  return Stream.decodeText(program.stdout)
}, Stream.unwrap)

layer(NodeServices.layer)("liveTypesMain", (it) => {
  it.effect(
    "answers the first message before it loads the rest, which can take too long on a busy computer",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const source = yield* cli
        const directory = yield* fs.makeTempDirectoryScoped()
        yield* fs.makeDirectory(path.join(directory, "src", "internal"), { recursive: true })
        // The rest is not there, so the program ends when it goes on.
        yield* Effect.forEach(
          ["package.json", "src/liveTypesMain.ts", "src/internal/contentMapperStart.ts"],
          (file) => fs.copyFile(path.join(source, file), path.join(directory, file)),
          { discard: true }
        )
        const message = yield* initialize
        const written = run(directory, [message.subarray(0, 30), message.subarray(30)])
        assert.strictEqual(yield* Stream.mkString(written), introduction)
      }),
    60_000
  )

  it.effect(
    "reads on where the first message ends",
    () =>
      Effect.gen(function* () {
        const close = yield* framed(2, "closeProject", { projectHandle: "never opened" })
        const written = run(yield* cli, [Bytes.concat([yield* initialize, close])])
        const text = yield* written.pipe(
          Stream.scan(
            () => "",
            (all, part) => all + part
          ),
          Stream.takeUntil((all) => String.endsWith(all, "null}")),
          Stream.runLast
        )
        assert.deepStrictEqual(
          text,
          Option.some(`${introduction}Content-Length: 38\r\n\r\n{"jsonrpc":"2.0","id":2,"result":null}`)
        )
      }),
    60_000
  )
})
