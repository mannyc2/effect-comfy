/** Writes all that the pages show. Each part has a process of its own, and `DOCS_JOBS` says how many of them run at a time. */
import { Array, Config, Console, Effect, FileSystem, Path, Schema } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { folder } from "./files.ts"

class PartFailed extends Schema.TaggedError<PartFailed, { readonly brand: unique symbol }>()("PartFailed", {
  part: Schema.String,
  code: Schema.Int
}) {
  override get message(): string {
    return `${this.part} ended with ${this.code}.`
  }
}

const docs = import.meta.dirname + "/.."

const bun = Effect.fnUntraced(function* (args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const code = yield* spawner.exitCode(
    ChildProcess.make("bun", args, {
      cwd: docs,
      env,
      extendEnv: true,
      forceKillAfter: "3 seconds",
      stdin: "ignore",
      // A part that fails says why there: Effect's logger writes to it.
      stdout: "inherit",
      stderr: "inherit"
    })
  )
  yield* code === 0 ? Effect.void : new PartFailed({ part: Array.join(["bun", ...args], " "), code })
})
const script = (name: string, env?: Readonly<Record<string, string>>) =>
  bun(["--conditions=@effect-comfy/source", `scripts/${name}.ts`], env)

// A process for each core fills the memory of a machine with many.
const jobs = Config.Int("DOCS_JOBS").pipe(Config.withDefault(3))
// A process needs more memory the more it writes, so each writes a small part and ends.
const parts = 12

export const all = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  // `DOCS_DATA=kept` builds the site again from what the last run wrote.
  if ((yield* Config.String("DOCS_DATA").pipe(Config.withDefault(""))) !== "kept") {
    const concurrency = yield* jobs
    yield* bun(["x", "tsc", "-b", "../../packages/effect-comfy"])
    yield* script("gather")
    yield* Effect.all(
      [
        script("reference/main"),
        script("figures/main"),
        ...Array.makeBy(parts, (index) => script("main", { DOCS_PART: `${index}/${parts}` }))
      ],
      { concurrency, discard: true }
    )
    // These are timed while they run, so nothing else does.
    yield* script("programs")
    // It shows the programs, and leads into the reference.
    yield* script("guides/main")
    // It reads what the others wrote.
    yield* script("search/main")
  }
  yield* fs.copy(path.join(docs, "public"), path.join(docs, folder, "public"), { overwrite: true })
}).pipe(Effect.tapError((error) => Console.error(error.message)))
