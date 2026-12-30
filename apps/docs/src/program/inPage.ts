/** The programs of `samples/programs`, as the build has made them for the page. */
import { Array, Effect, Layer, Option, Record, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { chunk, DidNotLoad } from "../app/chunk.ts"
import { fileOf as nameOf, setupOf, type Visit } from "./forPage.ts"
import { Module, type Part, partOf, play, Site } from "./play.ts"

const modules = import.meta.glob("/samples/programs/**/*.ts")
/** The same files as text, for what they say of how to run them. */
const sources = import.meta.glob<string>("/samples/programs/**/*.ts", { query: "?raw", import: "default" })

/** There is no such program: a page asks for one that the build hasn't made. */
class NoProgram extends Schema.TaggedError<NoProgram, { readonly brand: unique symbol }>()("NoProgram", {
  id: Schema.String
}) {}

const layerSite = Layer.effect(
  Site,
  Effect.map(HttpClient.HttpClient, (client) => ({
    bytes: (address) =>
      HttpClient.filterStatusOk(client)
        .get(address)
        .pipe(
          Effect.flatMap((response) => response.arrayBuffer),
          Effect.mapBoth({
            onFailure: (cause) => new DidNotLoad({ cause }),
            onSuccess: (buffer) => new Uint8Array(buffer)
          }),
          // The site has them, whatever network the program is on.
          Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch)
        )
  }))
)

const fileOf = <A>(files: Record.ReadonlyRecord<string, () => Promise<A>>, id: string) =>
  Effect.fromOption(Record.get(files, `/samples/programs/${id}.ts`), () => new NoProgram({ id })).pipe(
    Effect.orDie,
    Effect.flatMap((load) => chunk(load))
  )

const load = Effect.fnUntraced(function* (id: string) {
  const program = yield* Effect.orDie(Schema.decodeUnknownEffect(Module)(yield* fileOf(modules, id)))
  const setup = setupOf(yield* fileOf(sources, id))
  const part: Part = { ...partOf(program, setup.env), file: nameOf(id, setup) }
  return { program, setup, part }
})

/** Someone who uses the web page of a program, in place of whoever its notes tell of. */
export interface Guest {
  readonly words?: string | undefined
  /** The button that they started it with. */
  readonly pressed?: string | undefined
  readonly presses: Stream.Stream<string>
}

const visitOf = (visit: Visit, { pressed, words = visit.words }: Guest): Visit =>
  pressed === undefined
    ? { ...visit, words }
    : // They have the page open and the words in it.
      { words, pause: 0, presses: [{ button: pressed, after: 0 }] }

/** Runs one, with what someone put in the place of values in its code, by `keyOf`. */
export const run = (id: string, values: Record.ReadonlyRecord<string, string | number>, guest: Guest) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const { part, program, setup } = yield* load(id)
      const beside = yield* Effect.forEach(setup.beside, (other) => load(other))
      const caller = yield* Effect.transposeOption(Option.map(setup.caller, (other) => load(other.id)))
      const visit = Option.orElse(setup.visit, () => Option.flatMap(caller, (each) => each.setup.visit))
      return play({
        ...part,
        ...partOf(program, setup.env, (key, value) => Option.getOrElse(Record.get(values, key), () => value)),
        beside: Array.map(beside, (each) => each.part),
        caller: Option.getOrUndefined(Option.map(caller, (each) => each.part)),
        files: setup.files,
        away: setup.away,
        visit: Option.getOrUndefined(Option.map(visit, (each) => visitOf(each, guest))),
        presses: guest.presses,
        stop: Option.getOrUndefined(setup.stop),
        hasTalk: Option.isSome(setup.talk)
      })
    })
  ).pipe(Stream.provide(layerSite))
