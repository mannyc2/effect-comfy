/** A small library, read as the real one is. */
import { NodeServices } from "@effect/platform-node"
import { Array, Context, Effect, Layer, Option } from "effect"
import * as Compiler from "../../scripts/reference/compiler.ts"
import { makeExports, type Entry } from "../../scripts/reference/exports.ts"
import { makeKnown, type KnownNames } from "../../scripts/reference/known.ts"
import { type Module, readLibrary } from "../../scripts/reference/library.ts"
import * as Names from "../../scripts/reference/names.ts"
import { makeValues } from "../../scripts/reference/values.ts"
import * as Written from "./small/src/index.ts"

const folder = `${import.meta.dirname}/small`

export class Small extends Context.Service<
  Small,
  {
    readonly modules: ReadonlyArray<Module>
    readonly entries: ReadonlyArray<Entry>
    /** One of its exports: `Notes.read`. */
    readonly entry: (name: string) => Entry
    readonly known: KnownNames
    readonly names: Names.Names["Service"]
  }
>()("test/Small") {}

const read = Layer.unwrap(
  Effect.map(readLibrary(folder), ({ entries: entryPoints }) =>
    Layer.effect(
      Small,
      Effect.gen(function* () {
        const names = yield* Names.Names
        const readExport = yield* makeExports(makeValues(entryPoints, { client: Written }))
        const modules = Array.flatMap(entryPoints, ({ modules: own }) => own)
        const entries = Array.flatten(
          yield* Effect.forEach(modules, (module) =>
            Effect.forEach(module.exports, (exported) => readExport(module, exported))
          )
        )
        return Small.of({
          modules,
          entries,
          entry: (name) =>
            Option.getOrThrow(Array.findFirst(entries, (each) => `${each.module.name}.${each.name}` === name)),
          known: makeKnown({ modules, entries, providers: [], names: [names] }),
          names
        })
      })
    ).pipe(Layer.provide(Names.layer(entryPoints)))
  )
)

export const layer = read.pipe(
  Layer.provide(Compiler.layer(`${folder}/tsconfig.json`)),
  Layer.provide(NodeServices.layer)
)
