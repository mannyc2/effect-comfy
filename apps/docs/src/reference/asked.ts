/** Finds exports by their name, their kind and the names in their types, all at once. */
import { Array, Option, Order, Record, String } from "effect"
import { found } from "../search/rank.ts"
import type { ReferenceSearch } from "../routes.ts"
import type { Kind, Listed, Listing } from "./Data.ts"

/** What the names in a type are there for. */
export const relations = ["takes", "gives", "fails", "needs"] as const
export type Relation = (typeof relations)[number]

/** What someone looks for. What is left out can be anything. */
export type Asked = ReferenceSearch

export const isAsked = ({ fails, find, gives, kind, needs, since, takes }: Asked): boolean =>
  Array.some([find, kind, since, takes, gives, fails, needs], (each) => each !== undefined && each !== "")

/** What is chosen for a part of the question, or nothing. */
export const chosenIn = (asked: Asked, part: keyof Asked): string =>
  Option.getOrElse(Option.fromUndefinedOr(asked[part]), () => "")

const isCalled = (listing: Listing, places: ReadonlyArray<string>, name: string) =>
  Array.some(places, (to) => Option.contains(Record.get(listing.names, to), name))

const matches =
  (listing: Listing, { find: _, kind, since, ...types }: Asked) =>
  (each: Listed): boolean =>
    (kind === undefined || each.kind === kind) &&
    (since === undefined || each.since === since) &&
    Array.every(relations, (relation) => {
      const name = types[relation]
      return name === undefined || isCalled(listing, each[relation], name)
    })

/** The module that something is in, by where it leads. */
const homeOf = (to: string) => String.replace(to, /#.*$/, "")

/** How many of these names its type doesn't show: they are further in, as in the options that it takes. */
const unseen = (listing: Listing, names: ReadonlyArray<string>, { type = [] }: Listed): number => {
  const shown = Array.flatMap(type, ({ to }) => (to === undefined ? [] : [to]))
  return Array.countBy(names, (name) => !isCalled(listing, shown, name))
}

/**
 * Those that are all that is asked, by how well the name fits. Without a name, those whose type
 * shows what was asked for come first, and of them the ones in the same module as that.
 */
export const answersTo = (listing: Listing, asked: Asked): ReadonlyArray<Listed> => {
  const isAnswer = matches(listing, asked)
  const fitting = Array.filter(listing.exports, (each) => isAnswer(each))
  const { find = "" } = asked
  if (String.trim(find) !== "") {
    return found(find, fitting, ({ name }) => ({ title: name }))
  }
  const names = Array.flatMap(relations, (relation) => Option.toArray(Option.fromUndefinedOr(asked[relation])))
  const homes = Array.flatMap(Record.toEntries(listing.names), ([to, name]) =>
    Array.contains(names, name) ? [homeOf(to)] : []
  )
  return Array.sort(
    fitting,
    Order.combine(
      Order.mapInput(Order.Number, (each: Listed) => unseen(listing, names, each)),
      Order.mapInput(Order.Boolean, ({ to }: Listed) => !Array.contains(homes, homeOf(to)))
    )
  )
}

export interface Counted {
  readonly value: string
  readonly count: number
}

const most = Order.combine(
  Order.mapInput(Order.flip(Order.Number), ({ count }: Counted) => count),
  Order.mapInput(Order.String, ({ value }: Counted) => String.toLowerCase(value))
)

const counted = (values: ReadonlyArray<string>): ReadonlyArray<Counted> =>
  Array.sort(
    Array.map(Record.toEntries(Array.groupBy(values, (value) => value)), ([value, all]) => ({
      value,
      count: all.length
    })),
    most
  )

/** What a relation can be with the rest as it is asked, and how many answers each has. */
export const namesFor = (listing: Listing, asked: Asked, relation: Relation): ReadonlyArray<Counted> =>
  counted(
    Array.flatMap(answersTo(listing, { ...asked, [relation]: undefined }), (each) =>
      Array.getSomes(Array.map(each[relation], (to) => Record.get(listing.names, to)))
    )
  )

export const kindsFor = (listing: Listing, asked: Asked): ReadonlyArray<Counted> =>
  counted(Array.map(answersTo(listing, { ...asked, kind: undefined }), ({ kind }) => kind))

export const versionsFor = (listing: Listing, asked: Asked): ReadonlyArray<Counted> =>
  counted(Array.map(answersTo(listing, { ...asked, since: undefined }), ({ since }) => since))

/** Several of a kind, in a sentence. */
export const plurals: Readonly<Record<Kind, string>> = {
  service: "services",
  layer: "layers",
  procedure: "procedures",
  group: "groups of procedures",
  middleware: "middleware",
  reference: "references",
  function: "functions",
  effect: "effects",
  error: "errors",
  model: "models",
  type: "types",
  constant: "constants"
}
