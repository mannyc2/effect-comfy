/** Where the build writes. `.generated/public` is served as it is. */
import { Effect, FileSystem, Path, Schema, Predicate } from "effect"

export const folder = ".generated"

/** Writes a file below `.generated/public`, at the address it is to have. */
export const publish = Effect.fnUntraced(function* (name: string, content: string | Uint8Array) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(folder, "public", name)
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  yield* Predicate.isString(content) ? fs.writeFileString(file, content) : fs.writeFile(file, content)
})

/**
 * Writes a file that later builds use again. It has its name once it is whole,
 * so one that a stopped build began isn't taken for it.
 */
export const writeWhole = Effect.fnUntraced(function* (file: string, content: Uint8Array) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const begun = `${file}.${process.pid}`
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  yield* fs.writeFile(begun, content)
  yield* fs.rename(begun, file)
})

/** The data of a page, which `Pages` reads. */
export const publishData = Effect.fnUntraced(function* <A, I>(name: string, schema: Schema.Codec<A, I>, value: A) {
  yield* publish(`data/${name}.json`, yield* Schema.encodeEffect(Schema.fromJsonString(schema))(value))
})
