/** The workflows of this site, where the build has made them. */
import { NodeServices } from "@effect/platform-node"
import { Array, Effect, FileSystem, Schema, String } from "effect"
import { RecipePage } from "../../src/data/RecipePage.ts"

const folder = `${import.meta.dirname}/../../.generated/public/data/recipes`
const decodePage = Schema.decodeUnknownEffect(Schema.fromJsonString(RecipePage))

/** Their ids. None where the data is not made, as on a fresh checkout. */
export const ids = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const names = (yield* fs.exists(folder)) ? yield* fs.readDirectory(folder) : []
  return Array.map(
    Array.filter(names, (name) => String.endsWith(name, ".json") && !String.endsWith(name, ".open.json")),
    (name) => String.slice(name, 0, -5)
  )
}).pipe(Effect.provide(NodeServices.layer))

export const textOf = (name: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(`${folder}/${name}.json`)).pipe(
    Effect.provide(NodeServices.layer)
  )

export const pageOf = (id: string) => Effect.flatMap(textOf(id), (text) => decodePage(text))
