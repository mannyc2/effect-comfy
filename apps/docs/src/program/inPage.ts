/** The programs of `samples/programs`, as the build has made them for the page. */
import { Array, Effect, Layer, Option, Record, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { Shelf } from "./comfy.ts"
import { fileOf as nameOf, setupOf, wordsOf } from "./forPage.ts"
import { Module, partOf, play } from "./play.ts"

const modules = import.meta.glob("/samples/programs/**/*.ts")
/** The same files as text, for what they say of how to run them. */
const sources = import.meta.glob<string>("/samples/programs/**/*.ts", { query: "?raw", import: "default" })

/** There is no such program: a page asks for one that the build hasn't made. */
class NoProgram extends Schema.TaggedError<NoProgram, { readonly brand: unique symbol }>()("NoProgram", {
  id: Schema.String
}) {}

const layerShelf = Layer.effect(
  Shelf,
  Effect.map(HttpClient.HttpClient, (client) => ({
    bytes: (address) =>
      HttpClient.filterStatusOk(client)
        .get(address)
        .pipe(
          Effect.flatMap((response) => response.arrayBuffer),
          Effect.map((buffer) => new Uint8Array(buffer)),
          // The site has them, whatever network the program is on.
          Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
          Effect.orDie
        )
  }))
)

const fileOf = <A>(files: Record.ReadonlyRecord<string, A>, id: string) =>
  Effect.fromOption(Record.get(files, `/samples/programs/${id}.ts`), () => new NoProgram({ id }))

const load = Effect.fnUntraced(function* (id: string) {
  const module = yield* fileOf(modules, id)
  const program = yield* Schema.decodeUnknownEffect(Module)(yield* Effect.promise(module))
  const source = yield* fileOf(sources, id)
  const setup = setupOf(yield* Effect.promise(source))
  return { program, setup, file: nameOf(id, setup) }
})

/** What someone put in the place of values in the code, by `keyOf`, and typed after a program's name. */
export interface Changes {
  readonly values: Record.ReadonlyRecord<string, string | number>
  readonly args: string | undefined
}

export const run = (id: string, { args, values }: Changes) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const { file, program, setup } = yield* load(id)
      const beside = yield* Effect.forEach(setup.beside, (other) => load(other))
      const caller = yield* Effect.transposeOption(Option.map(setup.caller, (other) => load(other)))
      return play({
        ...partOf(program, setup.env, (key, value) => Option.getOrElse(Record.get(values, key), () => value)),
        file,
        args: wordsOf(args ?? Option.getOrElse(setup.args, () => "")),
        beside: Array.map(beside, (each) => ({ ...partOf(each.program, each.setup.env), file: each.file })),
        caller: Option.getOrUndefined(Option.map(caller, (each) => partOf(each.program, each.setup.env))),
        files: setup.files,
        away: setup.away,
        hasTalk: Option.isSome(setup.talk)
      })
    }).pipe(Effect.orDie)
  ).pipe(Stream.provide(layerShelf))
