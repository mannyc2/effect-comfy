/** What exports have to do with each other, by what their types say. */
import { Array, Option, Order, Predicate, String } from "effect"
import type { Line } from "../../src/data/Doc.ts"
import type { Channels, Fields } from "../../src/reference/Data.ts"
import type { Entry } from "./exports.ts"

/** The names in the types of an export, by the place they have there. */
export interface Relations {
  readonly gives: ReadonlyArray<string>
  readonly takes: ReadonlyArray<string>
  readonly fails: ReadonlyArray<string>
  readonly needs: ReadonlyArray<string>
  /** A field of it is one, or it is a choice between them. */
  readonly holds: ReadonlyArray<string>
}

const namesIn = (line: Line): ReadonlyArray<string> => Array.flatMap(line, ({ to }) => (to === undefined ? [] : [to]))

const isOwn = (to: string) => String.startsWith(to, "/reference/")

const own = (lists: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<string> =>
  Array.dedupe(Array.filter(Array.flatten(lists), (to) => isOwn(to)))

const givenBy = (channels: Channels): ReadonlyArray<string> =>
  Predicate.isTagged(channels, "Layer") ? channels.gives.names : namesIn(channels.gives)

// A method takes what is before its last arrow.
const takenBy = (type: Line): ReadonlyArray<string> => {
  const at = Array.findLastIndex(type, ({ text }) => String.includes(text, "=>"))
  return Option.match(at, { onNone: () => [], onSome: (index) => namesIn(type.slice(0, index)) })
}

const fieldNames = (groups: ReadonlyArray<Fields>) =>
  Array.flatMap(groups, ({ fields, type }) => [
    ...(type === undefined ? [] : [namesIn(type)]),
    ...Array.map(fields, ({ type: each }) => namesIn(each))
  ])

export const relationsOf = ({ channels, has, kind, lists, returns, takes, to }: Entry): Relations => {
  const methods = kind === "service" ? Array.flatMap(has, ({ fields }) => fields) : []
  const all = [
    ...Option.toArray(channels),
    ...Array.flatMap(methods, ({ channels: each }) => (each === undefined ? [] : [each]))
  ]
  // A layer's service can be Effect's, such as the fonts that a drawing needs.
  const services = Array.dedupe(Array.flatMap(all, ({ needs }) => needs.names))
  const relations: Relations = {
    gives: [
      ...own([
        ...Array.map(all, (each) => givenBy(each)),
        Option.match(returns, { onNone: () => [], onSome: (line) => namesIn(line) })
      ]),
      ...Array.flatMap(all, (each) =>
        Predicate.isTagged(each, "Layer") ? Array.filter(each.gives.names, (name) => !isOwn(name)) : []
      )
    ],
    takes: own([...fieldNames(takes), ...Array.map(methods, ({ type }) => takenBy(type))]),
    fails: own(Array.map(all, ({ fails }) => fails.names)),
    needs: services,
    holds: Array.filter(
      own([
        ...(kind === "service" ? [] : fieldNames(has)),
        ...(kind === "group" ? [] : Array.map(lists, ({ items }) => items))
      ]),
      (name) => name !== to
    )
  }
  return relations
}

export type Relation = keyof Relations

/** Who gives, takes, fails with, needs or holds each name. */
export const usersOf = (entries: ReadonlyArray<{ readonly entry: Entry; readonly relations: Relations }>) => {
  const users = new Map<string, Record<Relation, Array<string>>>()
  const at = (name: string) => {
    const found = users.get(name) ?? { gives: [], takes: [], fails: [], needs: [], holds: [] }
    users.set(name, found)
    return found
  }
  for (const { entry, relations } of entries) {
    for (const relation of ["gives", "takes", "fails", "needs", "holds"] as const) {
      for (const name of relations[relation]) {
        if (name !== entry.to) {
          at(name)[relation].push(entry.to)
        }
      }
    }
  }
  return (name: string): Relations => users.get(name) ?? { gives: [], takes: [], fails: [], needs: [], holds: [] }
}

/** In the order of the names themselves. */
export const byName = Order.mapInput(Order.String, (name: string) => String.toLowerCase(name))
