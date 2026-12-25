/** What a workflow's author calls things: the titles of nodes, and the names of a subgraph's inputs. */
import { Array, Option, Record, String } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import type { Doc } from "../data/Doc.ts"
import type { Api } from "../estimate/settings.ts"
import { camelCase, isName } from "./names.ts"
import { addressOf } from "./places.ts"

/** Titles that say no more than the kind of node. */
const plainTitle =
  /^(?:text|string|int|integer|float|number|boolean|image|video|audio|primitive|switch|if\/else switch)(?: ?\(?multiline\)?)?$/i

/** What the author calls a node, as names, the most telling first. */
export const callings = (title: string, className: string, classType: string): ReadonlyArray<string> => {
  const [, before = title, inside] = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(title) ?? []
  const isItsOwn = (text: string) => text !== className && text !== classType
  return Array.filter(
    Array.map(
      Array.filter(
        Array.map(
          Array.filter([before, ...(inside === undefined ? [] : [inside])], (text) => isItsOwn(text)),
          // `Load style image` is about the style image.
          (text) => text.replace(/^load /i, "")
        ),
        (text) => isItsOwn(text) && !plainTitle.test(text)
      ),
      (text) => camelCase(text)
    ),
    (name) => isName(name) && name.length <= 32
  )
}

/** Inputs whose name says no more than what kind of thing they take. */
const vague = [
  "image",
  "images",
  "input",
  "pixels",
  "value",
  "text",
  "string",
  "a",
  "b",
  "mask",
  "video",
  "audio",
  "any",
  "on_true",
  "on_false",
  "source"
]

/** `quality` of `format.quality`. */
export const lastOf = (key: string) => Option.getOrElse(Array.last(String.split(key, ".")), () => key)

/** What the inputs are called that a node is linked to: first those that an author gave a name, on a subgraph's node. */
export const usesOf = (doc: Doc, api: Api): Readonly<Record<string, ReadonlyArray<string>>> => {
  const labels = new Map(
    Array.flatMap(doc.levels, ({ nodes }) =>
      Array.flatMap(nodes, ({ id, inputs }) =>
        Array.map(inputs, ({ key, label = key }) => [addressOf({ node: id, key }), label] as const)
      )
    )
  )
  const onCanvas = Array.flatMap(doc.levels, ({ wires }) =>
    Array.map(wires, ({ from, to }) => ({ id: from.node, key: labels.get(addressOf(to)) ?? to.key }))
  )
  const inRun = Array.flatMap(Record.values(api), ({ inputs }) =>
    Array.flatMap(Record.toEntries(inputs), ([key, value]) =>
      Array.map(Option.toArray(ApiWorkflow.followLink(api, value)), ({ id }) => ({ id, key }))
    )
  )
  return Record.map(
    Array.groupBy([...onCanvas, ...inRun], ({ id }) => id),
    (uses) => Array.dedupe(Array.map(uses, ({ key }) => lastOf(key)))
  )
}

/** An input of a subgraph's node, which stands for one or more inside. */
export interface Slot {
  /** What its author calls it. */
  readonly label: string
  readonly sets: ReadonlyArray<string>
}

/** What is set on the workflow's own canvas for the inside of its subgraphs. */
export const slotsOf = ({ levels: [canvas] }: Doc): ReadonlyArray<Slot> =>
  Array.flatMap(canvas.nodes, ({ inputs }) =>
    Array.flatMap(inputs, ({ from, key, label = key, sets = [] }) =>
      from === undefined && sets.length > 0 ? [{ label, sets: Array.map(sets, (each) => addressOf(each)) }] : []
    )
  )

/** Those of the names that say something, as names of a function's inputs. */
export const telling = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(
    Array.map(
      Array.filter(names, (each) => !Array.contains(vague, each.replace(/_?\d+$/, ""))),
      (each) => camelCase(each.replace(/\(.*\)/, ""))
    ),
    (each) => isName(each)
  )
