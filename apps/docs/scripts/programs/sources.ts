/** The files of `samples`, and which of them belong to a program. */
import { Array, Effect, FileSystem, HashMap, Option, Path, String } from "effect"
import { setupOf } from "../../src/program/forPage.ts"

/** Every file of code and of data in a folder, by its path. */
export const textsIn = Effect.fnUntraced(function* (place: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const names = (yield* fs.stat(place)).type === "File" ? [""] : yield* fs.readDirectory(place, { recursive: true })
  const files = Array.filter(names, (name) => name === "" || /\.(?:ts|json)$/.test(name))
  return yield* Effect.forEach(files, (name) =>
    Effect.map(fs.readFileString(path.join(place, name)), (text) => [path.join(place, name), text] as const)
  )
})

/** What a file is made of when it only stands for another, for its importers to have it beside them. */
const standsFor = /^export \* from "[^"]+"$/

export interface Source {
  readonly id: string
  readonly text: string
}

export const read = Effect.fnUntraced(function* (folder: string) {
  const path = yield* Path.Path
  const texts = HashMap.fromIterable(yield* textsIn(path.resolve(folder, "..")))
  const at = (id: string) => `${folder}/${id}.ts`
  const idOf = (file: string) => String.replace(path.relative(folder, file), /\.ts$/, "")
  const textOf = (file: string) => Option.getOrElse(HashMap.get(texts, file), () => "")

  /** A file with all that it imports from beside it, and what runs while it does. */
  const closure = (file: string, seen: ReadonlyArray<string>): ReadonlyArray<string> =>
    Array.contains(seen, file)
      ? seen
      : Option.match(HashMap.get(texts, file), {
          onNone: () => seen,
          onSome: (source) => {
            const imports = Array.map(
              Array.fromIterable(String.matchAll(source, /from "(\.[^"]+)"/g)),
              ([, name = ""]) => path.resolve(path.dirname(file), name)
            )
            const beside = Array.map(setupOf(source).beside, (id) => at(id))
            return Array.reduce([...imports, ...beside], [...seen, file], (all: ReadonlyArray<string>, each) =>
              closure(each, all)
            )
          }
        })

  /** All that a program is made of, its own file first, and that of who calls it. */
  const filesOf = (id: string): ReadonlyArray<string> =>
    Array.reduce(
      Array.map(Option.toArray(setupOf(textOf(at(id))).caller), (caller) => at(caller.id)),
      closure(at(id), []),
      (all: ReadonlyArray<string>, file) => closure(file, all)
    )

  return {
    /** Those that run, or that are tests. The others are only there for them to import. */
    programs: Array.map(
      Array.filter(
        Array.fromIterable(HashMap.toEntries(texts)),
        ([file, text]) => String.startsWith(file, `${folder}/`) && /\brunMain\b|\bit\.effect\(/.test(text)
      ),
      ([file, text]): Source => ({ id: idOf(file), text })
    ),
    textOf: (id: string): string => textOf(at(id)),
    /** All that a program is made of, its own text first. */
    allOf: (id: string): ReadonlyArray<string> => Array.map(filesOf(id), (file) => textOf(file)),
    /** The files of its own that a reader of it wants to see too. */
    besideOf: (id: string): ReadonlyArray<Source> =>
      Array.map(
        Array.filter(
          Array.drop(filesOf(id), 1),
          (file) =>
            String.startsWith(file, `${folder}/`) &&
            path.basename(file) !== "nodes.ts" &&
            !standsFor.test(String.trim(textOf(file)))
        ),
        (file) => ({ id: idOf(file), text: textOf(file) })
      )
  }
})
