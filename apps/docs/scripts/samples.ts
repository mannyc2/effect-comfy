/** The programs in `samples`, as the pages show them. Those in `samples/wrong` must not compile. */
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
  const right = yield* Effect.forEach(yield* filesIn("samples"), ({ name, source }) =>
    Effect.map(read(`${name}.ts`, source), (code) => [name, code] as const)
  )
  const wrong = yield* Effect.forEach(yield* filesIn("samples/wrong"), ({ name, source }) =>
    Effect.map(read(`${name}.ts`, source, { isWrong: true }), (code) => [name, code] as const)
  )
  yield* publishData("samples", Samples, Record.fromEntries([...right, ...wrong]))
})
