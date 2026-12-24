import { Array, Predicate, Record, Result, String } from "effect"

/** The condition this workspace alone resolves, to a package's source. */
const SOURCE = "@effect-comfy/source"

// An entry with nothing but the source condition is for this workspace alone, such as a subpath not yet published. One
// with any other condition is for npm users too, so one that lost its `default` by mistake is still checked.
const isPublished = (target: unknown): boolean =>
  !Predicate.isObject(target) || Array.some(Record.keys(target), (condition) => condition !== SOURCE)

/** The specifiers npm users can import a package by, from its `exports`. */
export const entryPoints = (manifest: {
  readonly name: string
  readonly exports?: Readonly<Record<string, unknown>> | undefined
}): ReadonlyArray<string> =>
  Array.filterMap(Record.toEntries(manifest.exports ?? {}), ([key, target]) =>
    key === "./package.json" || String.includes(key, "*") || !isPublished(target)
      ? Result.failVoid
      : Result.succeed(key === "." ? manifest.name : `${manifest.name}${String.slice(key, 1)}`)
  )
