/**
 * The files a run's values may name, so that under `storage: "local"` a run
 * goes to the backend its inputs were uploaded to.
 */
import { Array, Option, Predicate, Record, String } from "effect"
import type { FolderType, ImageRef } from "../../ComfySchema.ts"

// A request is untrusted: stop reading its values after this many.
const MAX_VALUES = 10_000

// The suffixes ComfyUI reads off an input's file name to pick its folder
// (`folder_paths.annotated_filepath`); without one it is in the input folder.
const annotations: ReadonlyArray<readonly [suffix: string, type: FolderType]> = [
  [" [output]", "output"],
  [" [input]", "input"],
  [" [temp]", "temp"]
]

// Every string in `values`, however deeply nested. At most `MAX_VALUES`
// values are ever queued, so a huge or deep payload costs bounded work.
const stringsIn = (values: ReadonlyArray<unknown>): ReadonlyArray<string> => {
  const found: Array<string> = []
  const pending: Array<unknown> = Array.take(values, MAX_VALUES)
  let queued = pending.length
  while (Array.isArrayNonEmpty(pending)) {
    const value = pending.pop()
    if (Predicate.isString(value)) {
      found.push(value)
      continue
    }
    const children = Array.isArray(value) ? value : Predicate.isObject(value) ? Record.values(value) : []
    const room = Array.take(children, MAX_VALUES - queued)
    queued += room.length
    pending.push(...room)
  }
  return found
}

/**
 * The file `value` names when an input that loads a file holds it, as ComfyUI
 * reads it: `<subfolder>/<filename>`, with an optional folder suffix.
 */
export const fileRefOf = (value: string): Option.Option<ImageRef> => {
  const [type, path] = Option.getOrElse(
    Array.findFirst(annotations, ([suffix, folder]) =>
      String.endsWith(value, suffix)
        ? Option.some([folder, String.slice(value, 0, -suffix.length)] as const)
        : Option.none()
    ),
    () => ["input", value] as const
  )
  const slash = String.lastIndexOf(path, "/")
  const ref = Option.match(slash, {
    onNone: () => ({ filename: path, subfolder: "", type }),
    onSome: (at) => ({ filename: String.slice(path, at + 1), subfolder: String.slice(path, 0, at), type })
  })
  return String.isEmpty(ref.filename) ? Option.none() : Option.some(ref)
}

/** The files any string in `values` (searched through nested objects and arrays) may name. */
export const fileRefsIn = (values: ReadonlyArray<unknown>): ReadonlyArray<ImageRef> =>
  Array.getSomes(Array.map(Array.dedupe(stringsIn(values)), (value) => fileRefOf(value)))
