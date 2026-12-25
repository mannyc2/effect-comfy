/** Code cut into tokens, each with what is known of the place it is at. */
import { Array, Number, Option, Order, String } from "effect"
import type { Line, Token } from "../data/Doc.ts"

/** A stretch of the source, and what a token inside it is of. */
export interface Mark {
  readonly start: number
  readonly end: number
  readonly token: Omit<Token, "text" | "kind">
}

const words = String.split(
  "import from export const as class extends function return yield await async for of in if else new type interface declare keyof typeof infer satisfies",
  " "
)
const values = ["true", "false", "null"]

// A single quote after a letter is an apostrophe.
const grammar =
  /(?<c>\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(?<s>"(?:[^"\\]|\\.)*"|(?<![\p{L}\p{N}])'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(?<n>(?<![\w$])-?\d[\w.]*)|(?<w>[\p{L}_$][\p{L}\p{N}_$]*)|(?<space>\s+)|(?<p>.)/gu

// An input can be called what TypeScript has a word for, such as `from`.
const kindOf = (found: RegExpMatchArray, isInput: boolean): Token["kind"] => {
  const groups = found.groups ?? {}
  if (groups["w"] !== undefined) {
    return Array.contains(isInput ? values : [...words, ...values], groups["w"]) ? "k" : undefined
  }
  return groups["c"] !== undefined
    ? "c"
    : groups["s"] !== undefined
      ? "s"
      : groups["n"] !== undefined
        ? "n"
        : groups["p"] !== undefined
          ? "p"
          : undefined
}

const isPlain = ({ error, input, output, to, type, wire }: Token): boolean =>
  Array.every([error, input, output, to, type, wire], (each) => each === undefined)

// Neighbors that say the same are one token.
const added = (line: ReadonlyArray<Token>, token: Token): ReadonlyArray<Token> =>
  Option.match(Array.last(line), {
    onNone: () => [token],
    onSome: (last) =>
      isPlain(last) && isPlain(token) && last.kind === token.kind
        ? [...line.slice(0, -1), { ...last, text: last.text + token.text }]
        : [...line, token]
  })

/** The lines of a source. Of marks that are inside each other, the inner one counts. */
export const linesOf = (source: string, marks: ReadonlyArray<Mark>): ReadonlyArray<Line> => {
  let waiting: ReadonlyArray<Mark> = Array.sortWith(marks, ({ end, start }) => start * 1e7 - end, Order.Number)
  const open: Array<Mark> = []
  const lines: Array<ReadonlyArray<Token>> = [[]]
  for (const found of String.matchAll(source, grammar)) {
    const at = found.index ?? 0
    const begun = Array.takeWhile(waiting, ({ start }) => start <= at)
    open.push(...begun)
    waiting = Array.drop(waiting, begun.length)
    while (open.length > 0 && (open.at(-1)?.end ?? 0) <= at) {
      open.pop()
    }
    const mark = open.at(-1)
    const kind = kindOf(found, mark?.token.input !== undefined)
    // A space in a value is a part of it only between two of its tokens, where nothing is to be seen.
    const isSpace = found.groups?.["space"] !== undefined
    const about = mark === undefined || isSpace ? {} : mark.token
    for (const [index, text] of String.split(found[0], "\n").entries()) {
      if (index > 0) {
        lines.push([])
      }
      if (text !== "") {
        lines[lines.length - 1] = added(lines.at(-1) ?? [], { text, ...(kind !== undefined && { kind }), ...about })
      }
    }
  }
  return lines
}

/** Which line each of these places is on, from 0. The places are in order. */
export const lineAt = (source: string): ((offset: number) => number) => {
  const starts = Array.map(Array.fromIterable(String.matchAll(source, /\n/g)), ({ index = 0 }) => index)
  return (offset) => {
    let [low, high] = [0, starts.length]
    while (low < high) {
      const middle = Math.floor(Number.sum(low, high) / 2)
      if ((starts.at(middle) ?? 0) < offset) {
        low = middle + 1
      } else {
        high = middle
      }
    }
    return low
  }
}
