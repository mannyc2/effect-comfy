/**
 * Keeps a file that a command writes out of git.
 */
import { Array, Effect, FileSystem, Option, Path, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { about } from "./unusable.ts"

/**
 * Run from a git hook, git would answer for the repository the hook names in
 * these, whatever folder it is run in.
 */
export const environment = {
  GIT_DIR: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined
}

// Whether git, run in the file's folder, answers yes. It does not when there is
// no git or no repository.
const says = Effect.fnUntraced(function* (file: string, ...args: ReadonlyArray<string>) {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const command = ChildProcess.make("git", [...args, "--", path.basename(file)], {
    cwd: path.dirname(file),
    env: environment,
    extendEnv: true,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    forceKillAfter: "1 second"
  })
  return yield* Effect.orElseSucceed(
    Effect.map(spawner.exitCode(command), (code) => code === ChildProcessSpawner.ExitCode(0)),
    () => false
  )
})

/** Whether git tracks the file, so that ignoring it would change nothing. */
export const isTracked = (file: string) => says(file, "ls-files", "--error-unmatch")

/**
 * Has git ignore the file, in the `.gitignore` beside it, and gives that one's
 * path when it had to be changed. The entry is added outside a repository too,
 * for the one that may be made there later.
 */
export const ignore = Effect.fnUntraced(function* (file: string) {
  if (yield* says(file, "check-ignore", "--quiet")) {
    return Option.none<string>()
  }
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const ignores = path.join(path.dirname(file), ".gitignore")
  const entry = `/${String.replace(path.basename(file), /[\\*?[\]]/g, "\\$&")}`
  const present = yield* about(ignores)(
    Effect.flatMap(fs.exists(ignores), (isThere) => (isThere ? fs.readFileString(ignores) : Effect.succeed("")))
  )
  if (Array.contains(String.split(present, /\r?\n/), entry)) {
    return Option.none<string>()
  }
  const start = present === "" || String.endsWith(present, "\n") ? present : `${present}\n`
  yield* about(ignores)(fs.writeFileString(ignores, `${start}${entry}\n`))
  return Option.some(ignores)
})
