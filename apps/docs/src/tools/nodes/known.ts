/** What the list of all classes says of one, once it is there. A chain in an address has only names. */
import { Array, Option, Record } from "effect"
import type { Titles } from "./board.ts"
import type { Chain, Wire } from "./chain.ts"
import type { Entry, NodeIndex } from "./Data.ts"

export interface Known {
  readonly entryOf: (name: string | undefined) => Option.Option<Entry>
  readonly titleOf: Titles
  readonly needsOf: (name: string) => Entry["needs"]
  /** The type of what runs through a wire of a chain. */
  readonly typeOf: (chain: Pick<Chain, "nodes">, wire: Wire) => string
}

/** Close enough to how wide the drawings make it, until the list is there. */
const guessed: Titles = (name) => ({ title: name, width: Math.min(225, 60 + name.length * 6.6) })

const nothing: Known = { entryOf: () => Option.none(), titleOf: guessed, needsOf: () => [], typeOf: () => "*" }

const make = ({ entries, ties }: NodeIndex): Known => {
  const byName = Record.fromEntries(Array.map(entries, (entry, place) => [entry.name, { ...entry, place }] as const))
  const entryOf = (name: string | undefined) => (name === undefined ? Option.none() : Record.get(byName, name))
  return {
    entryOf,
    titleOf: (name) => Option.getOrElse(entryOf(name), () => guessed(name)),
    needsOf: (name) => Option.match(entryOf(name), { onNone: () => [], onSome: ({ needs }) => needs }),
    typeOf: ({ nodes }, { from, key, output, to }) =>
      Option.match(Option.all([entryOf(nodes[from]), entryOf(nodes[to])]), {
        onNone: () => "*",
        onSome: ([source, target]) => {
          const given = Option.getOrElse(Array.get(source.gives, output), () => "*")
          return given !== "*"
            ? given
            : Option.match(
                Array.findFirst(
                  ties,
                  (tie) => tie[0] === source.place && tie[1] === output && tie[2] === target.place && tie[3] === key
                ),
                { onNone: () => "*", onSome: (tie) => tie[4] }
              )
        }
      })
  }
}

const all = new WeakMap<NodeIndex, Known>()

export const knownOf = (index: Option.Option<NodeIndex>): Known =>
  Option.match(index, {
    onNone: () => nothing,
    onSome: (each) => {
      const known = all.get(each) ?? make(each)
      all.set(each, known)
      return known
    }
  })
