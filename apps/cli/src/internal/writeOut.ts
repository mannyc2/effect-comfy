/** Writes what a command made to the file that its `--out` names. */
import { Effect, Equal, FileSystem, Path, Predicate } from "effect"
import { about, Unusable } from "./unusable.ts"

// By what the disk says, since a link has another name, and so has `Flow.json` for `flow.json` where case doesn't count, as on most Macs.
const isSameFile = Effect.fnUntraced(
  function* (one: string, other: string) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const [a, b] = yield* Effect.all([fs.stat(path.resolve(one)), fs.stat(path.resolve(other))])
    return a.dev === b.dev && Equal.equals(a.ino, b.ino)
  },
  Effect.orElseSucceed(() => false)
)

/**
 * Writes `made` to the file `out`, in a folder it makes. The file that the
 * command `read` is not replaced: what was made of it, a workflow without its
 * layout and notes or a drawing, can't be turned back into it.
 */
export const writeOut = Effect.fnUntraced(function* (out: string, made: string | Uint8Array, read?: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  if (read !== undefined && (yield* isSameFile(out, read))) {
    return yield* new Unusable({ given: out, reason: "This is the file it is made from. Give --out another name" })
  }
  return yield* about(out)(
    Effect.andThen(
      fs.makeDirectory(path.dirname(out), { recursive: true }),
      Predicate.isString(made) ? fs.writeFileString(out, made) : fs.writeFile(out, made)
    )
  )
})
