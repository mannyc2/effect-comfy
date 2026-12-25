/** The workflows that someone opened here. They stay in their browser, and go nowhere else. */
import { IndexedDb, IndexedDbDatabase, IndexedDbTable, IndexedDbVersion } from "@effect/platform-browser"
import { Array, Context, Effect, Layer, Option, Order, Record, Ref, Schema } from "effect"
import { Card } from "../data/Opened.ts"
import type { Placements } from "../data/Placements.ts"
import { Given } from "./Opening.ts"

export class Shelf extends Context.Service<
  Shelf,
  {
    /** The last one opened comes first. */
    readonly cards: Effect.Effect<ReadonlyArray<Card>>
    readonly keep: (card: Card, given: Given) => Effect.Effect<void>
    readonly given: (id: string) => Effect.Effect<Option.Option<Given>>
    /** Where a layout put everything, so that it needn't be found again. */
    readonly place: (id: string, tidy: Placements) => Effect.Effect<void>
    readonly forget: (id: string) => Effect.Effect<void>
  }
>()("docs/open/Shelf") {}

/** The oldest one makes room for a new one. */
const most = 60

const { Unknown } = Schema

/** A card as the browser has it, which an older version of the site can have written. */
const KeptCard = Schema.Struct({
  ...Record.map(Card.fields, () => Schema.optionalKey(Unknown)),
  id: Schema.String,
  at: Schema.Finite
})

/** The cards that this version of the site can read. */
export const readable = (kept: ReadonlyArray<typeof KeptCard.Type>): ReadonlyArray<Card> =>
  Array.getSomes(Array.map(kept, (each) => Schema.decodeUnknownOption(Card)(each)))

class Cards extends IndexedDbTable.make({ name: "cards", schema: KeptCard, keyPath: "id", indexes: { at: "at" } }) {}
class Files extends IndexedDbTable.make({
  name: "files",
  schema: Schema.Struct({ id: Schema.String, ...Given.fields }),
  keyPath: "id"
}) {}

class First extends IndexedDbVersion.make(Cards, Files) {}
class Database extends IndexedDbDatabase.make(First, (api) =>
  Effect.gen(function* () {
    yield* api.createObjectStore("cards")
    yield* api.createIndex("cards", "at")
    yield* api.createObjectStore("files")
  })
) {}

/** In the browser's own database. */
export const layerDatabase = Layer.effect(
  Shelf,
  Effect.gen(function* () {
    const api = yield* Database.getQueryBuilder
    const cards = Effect.map(api.from("cards").select("at"), (all) => Array.reverse(all))
    const both = api.withTransaction({ tables: ["cards", "files"], mode: "readwrite" })
    const forget = (id: string) =>
      both(Effect.andThen(api.from("cards").delete().equals(id), api.from("files").delete().equals(id)))
    // A browser can be full, or refuse. The page goes on with what it has.
    return Shelf.of({
      cards: Effect.orElseSucceed(
        Effect.map(cards, (all) => readable(all)),
        () => []
      ),
      keep: (card, given) =>
        both(Effect.andThen(api.from("cards").upsert(card), api.from("files").upsert({ id: card.id, ...given }))).pipe(
          Effect.andThen(cards),
          Effect.flatMap((all) => Effect.forEach(Array.drop(all, most), ({ id }) => forget(id), { discard: true })),
          Effect.ignore
        ),
      given: (id) => Effect.option(api.from("files").select().equals(id).first()),
      place: (id, tidy) =>
        api
          .from("files")
          .select()
          .equals(id)
          .first()
          .pipe(
            Effect.flatMap((file) => api.from("files").upsert({ ...file, tidy })),
            Effect.ignore
          ),
      forget: (id) => Effect.ignore(forget(id))
    })
  })
).pipe(Layer.provide(Database.layer("docs")))

/** For as long as the page is there. */
export const layerMemory = Layer.effect(
  Shelf,
  Effect.gen(function* () {
    const all = yield* Ref.make<ReadonlyArray<{ readonly card: Card; readonly given: Given }>>([])
    const find = (id: string) => Effect.map(Ref.get(all), (kept) => Array.findFirst(kept, ({ card }) => card.id === id))
    const without = (id: string) => Ref.update(all, (kept) => Array.filter(kept, ({ card }) => card.id !== id))
    return Shelf.of({
      cards: Effect.map(Ref.get(all), (kept) =>
        Array.sortWith(
          Array.map(kept, ({ card }) => card),
          ({ at }) => -at,
          Order.Number
        )
      ),
      keep: (card, given) =>
        Effect.andThen(
          without(card.id),
          Ref.update(all, (kept) => Array.append(kept, { card, given }))
        ),
      given: (id) => Effect.map(find(id), (found) => Option.map(found, ({ given }) => given)),
      place: (id, tidy) =>
        Ref.update(all, (kept) =>
          Array.map(kept, (each) => (each.card.id === id ? { ...each, given: { ...each.given, tidy } } : each))
        ),
      forget: (one) => without(one)
    })
  })
)

/** A browser that keeps nothing, as some private windows do, has the shelf until the page is closed. */
export const layer = layerDatabase.pipe(
  Layer.provide(IndexedDb.layerWindow),
  Layer.catchCause(() => layerMemory)
)
