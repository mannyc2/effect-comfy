/** The layers of Effect's own packages, for what a layer of the library leaves to the platform it runs on. */
import { Array, Effect, FileSystem, Option, Predicate, String } from "effect"
import { SignatureKind } from "typescript/unstable/async"
import type { Names as Reached } from "../../src/reference/Data.ts"
import { makeChannels } from "./channels.ts"
import { Compiler } from "./compiler.ts"
import { Names } from "./names.ts"
import { folder } from "./samples.ts"

/** Where layers for a platform are. */
export const packages = [
  "@effect/platform-node",
  "@effect/platform-bun",
  "effect/http",
  "effect/socket",
  "effect/persistence",
  "effect/reactivity",
  "effect/ai"
]

export interface Provider {
  readonly to: string
  readonly gives: Reached
  readonly fails: Reached
  readonly needs: Reached
  /** It has to be called for the layer. */
  readonly isCalled: boolean
}

/** Every layer of those packages, and every function that makes one. */
export const readProviders = Effect.gen(function* () {
  const compiler = yield* Compiler
  const names = yield* Names
  const channels = yield* makeChannels
  const root = yield* Effect.flatMap(FileSystem.FileSystem, (fs) => fs.realPath(folder))
  const file = yield* compiler.file(`${root}/others.ts`)
  const exportsOf = Effect.fnUntraced(function* (symbol: Parameters<typeof compiler.target>[0]) {
    const target = yield* compiler.target(symbol)
    return yield* compiler.ask((checker) => checker.getExportsOfModule(target))
  })
  const [here = Option.none()] = yield* compiler.symbols([file])
  const entries = Option.isSome(here) ? yield* exportsOf(here.value) : []
  const modules = Array.flatten(yield* Effect.forEach(entries, (entry) => exportsOf(entry)))
  const layers = Array.filter(
    Array.flatten(yield* Effect.forEach(modules, (module) => exportsOf(module), { concurrency: 16 })),
    // One for tests gives a server's own client.
    ({ name }) => String.startsWith(name, "layer") && !String.includes(name, "Test")
  )
  const read = yield* Effect.forEach(
    layers,
    Effect.fnUntraced(function* (symbol) {
      const type = yield* compiler.ask((checker) => checker.getTypeOfSymbol(symbol))
      const [signature] =
        type === undefined
          ? []
          : yield* compiler.ask((checker) => checker.getSignaturesOfType(type, SignatureKind.Call))
      const returned =
        signature === undefined ? type : yield* compiler.ask((checker) => checker.getReturnTypeOfSignature(signature))
      const made = returned === undefined ? Option.none() : yield* channels.ofType(returned, [])
      const to = yield* names.ofSymbol(yield* compiler.target(symbol))
      return Option.flatMap(Option.all({ made, to }), ({ made: layer, to: place }) =>
        Predicate.isTagged(layer, "Layer")
          ? Option.some<Provider>({
              to: place,
              gives: layer.gives,
              fails: layer.fails,
              needs: layer.needs,
              isCalled: signature !== undefined
            })
          : Option.none()
      )
    }),
    { concurrency: 16 }
  )
  return Array.dedupeWith(Array.getSomes(read), (one, other) => one.to === other.to)
})
