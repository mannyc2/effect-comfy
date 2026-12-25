/** Every export in a line, to find it by its name or by what its type says. */
import { Array, Option, Order, Record, Schema, String } from "effect"
import type { Listed, Listing } from "../../src/reference/Data.ts"
import { brief, firstSentence } from "./docs.ts"
import type { Entry } from "./exports.ts"
import type { KnownNames } from "./known.ts"
import { oneLine } from "./oneLine.ts"
import type { Relations } from "./relations.ts"
import type { Tones } from "./tones.ts"

/** Two things that a search would show as one. */
export class SameName extends Schema.TaggedError<SameName, { readonly brand: unique symbol }>()("SameName", {
  title: Schema.String,
  places: Schema.Array(Schema.String)
}) {}

const isMade = ({ kind }: Entry) => Array.contains(["layer", "procedure", "function", "effect"], kind)

export const listingOf = (options: {
  readonly read: ReadonlyArray<{ readonly entry: Entry; readonly relations: Relations }>
  readonly known: KnownNames
  readonly tones: Tones
}) => {
  const { known, read, tones } = options
  const exports = Array.map(read, ({ entry, relations: { fails, gives, needs, takes } }): Listed => ({
    to: entry.to,
    name: known.named(entry.to).name,
    kind: entry.kind,
    from: entry.module.from,
    since: entry.since,
    says: brief(firstSentence(entry.docs)),
    ...Record.getSomes({
      type: Option.map(
        Option.filter(entry.shape, () => isMade(entry)),
        (shape) => tones.line(oneLine(shape))
      )
    }),
    takes,
    gives,
    fails,
    needs
  }))
  const places = Array.dedupe(
    Array.flatMap(exports, ({ fails, gives, needs, takes }) => [...takes, ...gives, ...fails, ...needs])
  )
  const names = Record.fromEntries(Array.map(places, (to) => [to, known.named(to).name] as const))
  const listing: Listing = {
    exports: Array.sortWith(exports, ({ name }: Listed) => String.toLowerCase(name), Order.String),
    names
  }
  return listing
}

/** The names that lead to more than one place. */
export const doubles = ({ names }: Listing): ReadonlyArray<SameName> =>
  Array.flatMap(Record.toEntries(Array.groupBy(Record.toEntries(names), ([, name]) => name)), ([name, places]) =>
    places.length < 2 ? [] : [new SameName({ title: name, places: Array.map(places, ([to]) => to) })]
  )
