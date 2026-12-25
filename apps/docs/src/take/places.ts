/** Every value that a workflow's code writes: which input it is, and how TypeScript calls that input's type. */
import { Array, Option, Record } from "effect"
import type { Value } from "../data/Doc.ts"
import { type Atom, type Entry, Layout, type Statement } from "./program.ts"
import { memberCode, quotedText, textIn } from "./text.ts"

export interface Place {
  readonly node: string
  /** The input, as ComfyUI is sent it: `steps`, or `format.quality`. */
  readonly key: string
  readonly value: Value
  /** Its input in `nodes.ts`, such as `Nodes.KSampler.inputs.steps`. None for a node whose inputs are not checked. */
  readonly input: Option.Option<string>
}

/** An input of a node, as `run --set` calls it. */
export const addressOf = ({ key, node }: { readonly node: string; readonly key: string }) => `${node}.${key}`

const isAtom = Layout.$is("Atom")
const isEntries = Layout.$is("Entries")

/** What an atom says, unless it is a name. */
export const valueIn = ({ kind, text }: Atom): Option.Option<Value> =>
  kind === "name"
    ? Option.none()
    : Option.some(kind === "text" ? textIn(text) : kind === "boolean" ? text === "true" : globalThis.Number(text))

type Type = Option.Option<string>

const placesIn = (node: string) => {
  const inside = (type: Type, path: string): Type => Option.map(type, (text) => `${text}${path}`)

  const of = (key: string, type: Type, value: Layout): ReadonlyArray<Place> =>
    Layout.$match(value, {
      Atom: (atom) =>
        Array.map(Option.toArray(valueIn(atom)), (said) => ({
          node,
          key: atom.about.input ?? key,
          value: said,
          input: type
        })),
      List: ({ items }) =>
        Array.flatMap(items, (item) =>
          isEntries(item)
            ? fields(
                // What is in a list that is one value has the name of that.
                Array.filter(item.entries, ({ input }) => input !== key),
                inside(type, ".fields")
              )
            : isAtom(item) && item.about.input !== undefined && item.about.input !== key
              ? of(key, inside(type, ".template"), item)
              : []
        ),
      Entries: ({ entries }) =>
        Array.flatMap(entries, ({ input, name, value: each }) =>
          input === undefined
            ? []
            : input === key
              ? // The choice that it stands for, and what comes with that.
                isEntries(each)
                ? fields(each.entries, inside(type, `.branches[${quotedText(name)}]`))
                : []
              : of(input, inside(type, ".template"), each)
        )
    })

  const fields = (entries: ReadonlyArray<Entry>, type: Type): ReadonlyArray<Place> =>
    Array.flatMap(entries, ({ input, name, value }) =>
      input === undefined ? [] : of(input, inside(type, memberCode(name)), value)
    )
  return fields
}

const placesOf = ({ inputs, isChecked, member, node, object }: Statement): ReadonlyArray<Place> =>
  placesIn(node)(inputs, isChecked ? Option.some(`${object}${member}.inputs`) : Option.none())

/** The values of a program, by address. */
export const places = (statements: ReadonlyArray<Statement>): Readonly<Record<string, Place>> =>
  Record.fromIterableWith(
    Array.flatMap(statements, (statement) => placesOf(statement)),
    (place) => [addressOf(place), place]
  )
