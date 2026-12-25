/** The programs of `samples/programs`, as the build has made them for the page. */
import { Array, Effect, Layer, Option, Record, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { Shelf } from "./comfy.ts"
import { setupOf, wordsOf } from "./forPage.ts"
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
  return { program, setup: setupOf(yield* Effect.promise(source)) }
})

/** What someone put in the place of values in the code, by `keyOf`, and typed after a program's name. */
export interface Changes {
  readonly values: Record.ReadonlyRecord<string, string | number>
  readonly args?: string | undefined
  /** The button of the web page that they pressed to start it, and what they press while it runs. */
  readonly pressed?: string | undefined
  readonly presses: Stream.Stream<string>
}

export const run = (id: string, { args, pressed, presses, values }: Changes) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const { program, setup } = yield* load(id)
      const beside = yield* Effect.forEach(setup.beside, (other) => load(other))
      const caller = yield* Effect.transposeOption(Option.map(setup.caller, (other) => load(other)))
      return play({
        ...partOf(program, setup.env, (key, value) => Option.getOrElse(Record.get(values, key), () => value)),
        args: wordsOf(args ?? Option.getOrElse(setup.args, () => "")),
        beside: Array.map(beside, (each) => partOf(each.program, each.setup.env)),
        caller: Option.getOrUndefined(Option.map(caller, (each) => partOf(each.program, each.setup.env))),
        files: setup.files,
        away: setup.away,
        visit: Option.getOrUndefined(
          Option.map(
            Option.orElse(setup.visit, () => Option.flatMap(caller, (each) => each.setup.visit)),
            (visit) => ({
              words: args ?? visit.words,
              ...(pressed === undefined
                ? { presses: visit.presses, pause: visit.pause }
                : { presses: [{ button: pressed, after: 0 }], pause: 0 })
            })
          )
        ),
        presses,
        hasTalk: Option.isSome(setup.talk)
      })
    }).pipe(Effect.orDie)
  ).pipe(Stream.provide(layerShelf))
