/** Which lines of a program make which nodes of its workflow, or say something of them. */
import { Array, Option, Order, Record, String } from "effect"
import type { ApiWorkflow } from "effect-comfy/workflow"
import type { Statement } from "../data/Doc.ts"

/** Where the first bracket that opens from a place on closes. Strings can have brackets of their own. */
const closeOf = (source: string, from: number): number => {
  let depth = 0
  let quote: string | undefined
  for (let at = from; at < source.length; at++) {
    const each = source[at]
    if (quote !== undefined) {
      if (each === "\\") {
        at++
      } else if (each === quote) {
        quote = undefined
      }
    } else if (each === '"' || each === "'" || each === "`") {
      quote = each
    } else if (each === "(" || each === "{" || each === "[") {
      depth++
    } else if (each === ")" || each === "}" || each === "]") {
      depth--
      if (depth === 0) {
        return at
      }
    }
  }
  return source.length - 1
}

/** A piece of the code that is about a node, from its first character to its last. */
interface Piece {
  readonly node: string
  readonly from: number
  readonly to: number
}

const matches = (source: string, pattern: RegExp) =>
  Array.map(Array.fromIterable(String.matchAll(source, pattern)), ({ 0: text, 1: name = "", index = 0 }) => ({
    name,
    from: index,
    to: index + text.length
  }))

/**
 * A call of a node's class makes a node. The calls of a class, and its nodes,
 * are in the same order: the one that `Graph.compile` finds them in. A class
 * that is only named, and a title or an address in a string, say of a node
 * that is there which one they mean.
 */
const piecesOf = (source: string, workflow: ApiWorkflow.ApiWorkflow): ReadonlyArray<Piece> => {
  const nodes = Record.toEntries(workflow)
  const ofClass = (name: string) =>
    Array.map(
      Array.filter(nodes, ([, node]) => node.class_type === name),
      ([id]) => id
    )
  const titled = (title: string) => Array.findFirst(nodes, ([, { _meta: meta }]) => meta?.title === title)
  const calls = Array.groupBy(matches(source, /\bNodes\.(\w+)\(/g), ({ name }) => name)
  const made = Array.flatMap(Record.toEntries(calls), ([name, all]) =>
    Array.zipWith(all, ofClass(name), ({ from, to }, node): Piece => ({ node, from, to: closeOf(source, to - 1) }))
  )
  const added = Array.flatMap(matches(source, /\.(?:add|memo)\(\s*Nodes\.(\w+),/g), ({ from, name }) =>
    Option.toArray(Option.map(Array.head(ofClass(name)), (node): Piece => ({ node, from, to: closeOf(source, from) })))
  )
  const named = Array.flatMap(
    [...matches(source, /\bNodes\.(\w+)(?=\))/g), ...matches(source, /\bclassType: "([^"]+)"/g)],
    ({ from, name, to }) => Option.toArray(Option.map(Array.head(ofClass(name)), (node): Piece => ({ node, from, to })))
  )
  const addressed = Array.flatMap(
    [...matches(source, /\btitle: "([^"]+)"/g), ...matches(source, /"([^".]+)\.\w+"/g)],
    ({ from, name, to }) => Option.toArray(Option.map(titled(name), ([node]): Piece => ({ node, from, to })))
  )
  return [...made, ...added, ...named, ...addressed]
}

/** The same as lines, those that are inside others last. */
export const linksIn = (source: string, workflow: ApiWorkflow.ApiWorkflow): ReadonlyArray<Statement> => {
  const lineAt = (place: number): number => String.split(String.slice(source, 0, place), "\n").length - 1
  return Array.sort(
    Array.map(piecesOf(source, workflow), ({ from, node, to }): Statement => ({
      node,
      from: lineAt(from),
      to: lineAt(to)
    })),
    Order.mapInput(Order.flip(Order.Number), ({ from, to }: Statement) => to - from)
  )
}

/** The node that a line is about: of pieces inside each other, the innermost. */
export const nodeOn = (lines: ReadonlyArray<Statement>, line: number): Option.Option<string> =>
  Option.map(
    Array.findLast(lines, ({ from, to }) => from <= line && line <= to),
    ({ node }) => node
  )

/** The lines of a node, without those of a node inside it. */
export const linesOn = (lines: ReadonlyArray<Statement>, node: string): ReadonlyArray<number> => {
  const own = Array.flatMap(lines, ({ from, node: each, to }) =>
    each === node ? Array.makeBy(to - from + 1, (index) => from + index) : []
  )
  return Array.dedupe(Array.filter(own, (line) => Option.contains(nodeOn(lines, line), node)))
}
