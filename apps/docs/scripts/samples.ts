/** The programs in `samples`, as the pages show them. */
import { Array, Effect, FileSystem, Record, String } from "effect"
import { publishData } from "./files.ts"
import { TypeScript } from "./typescript.ts"
import { Samples } from "../src/data/Samples.ts"

const filesIn = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem
  const names = Array.filter(
    yield* fs.readDirectory(folder),
    (name) => String.endsWith(name, ".ts") && name !== "nodes.ts"
  )
  return yield* Effect.forEach(names, (name) =>
    Effect.map(fs.readFileString(`${folder}/${name}`), (source) => ({
      name: String.replace(name, /\.ts$/, ""),
      source
    }))
  )
})

export const samples = Effect.gen(function* () {
  const { read } = yield* TypeScript
  const all = yield* Effect.forEach(yield* filesIn("samples"), ({ name, source }) =>
    Effect.map(read(`${name}.ts`, source), (code) => [name, code] as const)
  )
  yield* publishData("samples", Samples, Record.fromEntries(all))
})
