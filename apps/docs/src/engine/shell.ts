/** A command as someone types it, cut into tokens. */
import { Array, String } from "effect"
import type { Line, Token } from "../data/Doc.ts"

const grammar =
  /(?<c>(?<=^|\s)#.*)|(?<s>"(?:[^"\\]|\\.)*"|'[^']*')|(?<p>\\$|&&|\||(?<=\s)--(?=\s))|(?<rest>[^"'#\\&|]+|.)/g

const tokensOf = (line: string): Line =>
  Array.map(Array.fromIterable(String.matchAll(line, grammar)), ({ 0: text, groups = {} }): Token => {
    const kind =
      groups["c"] !== undefined ? "c" : groups["s"] !== undefined ? "s" : groups["p"] !== undefined ? "p" : undefined
    return { text, ...(kind !== undefined && { kind }) }
  })

export const shellLines = (source: string): ReadonlyArray<Line> =>
  Array.map(String.split(source, "\n"), (line) => tokensOf(line))

/** As an argument of a command: in quotes when it has to be, for the shells of a Mac and of Linux. */
export const quoted = (text: string): string =>
  /^[\w@%+=:,./-]+$/.test(text) ? text : `'${String.replaceAll(text, "'", `'\\''`)}'`
