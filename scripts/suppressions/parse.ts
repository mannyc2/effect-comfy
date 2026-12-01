/**
 * Reads the lint and type suppressions out of a file's text, for
 * `scripts/suppressions.ts`. Kept apart from that script, which runs on
 * import, so the parsing can be tested.
 */
import { Array, Option, Result, String } from "effect"

// A comment that starts with a directive; the rest of the line is its rules and reason.
const DIRECTIVE = /^\s*(?:\/\/|\/\*)\s*(oxlint-disable(?:-next-line|-line)?|@ts-expect-error)\b(.*)$/u

export interface Suppression {
  readonly file: string
  // Where it is, for the error; the ledger leaves it out so edits nearby do not change it.
  readonly line: number
  readonly directive: string
  readonly reason: string
}

/** One line's suppression: `oxlint-disable-next-line rules -- reason`, or `@ts-expect-error reason`. */
export const parse = (file: string, line: number, text: string): Result.Result<Suppression, void> => {
  const match = String.match(DIRECTIVE)(text)
  if (Option.isNone(match)) {
    return Result.failVoid
  }
  const [, directive = "", tail = ""] = match.value
  const rest = String.replace(/\*\/\s*$/u, "")(tail)
  if (directive === "@ts-expect-error") {
    return Result.succeed({ file, line, directive, reason: String.trim(rest) })
  }
  const [rules, ...reason] = String.split(rest, " -- ")
  return Result.succeed({
    file,
    line,
    directive: `${directive} ${String.trim(rules)}`,
    reason: String.trim(Array.join(reason, " -- "))
  })
}

/**
 * Every suppression in a file, with its line number. `linesIterator` ends a
 * line at `\n`, `\r\n` or `\r`, so a CRLF or CR file's directives are found too.
 */
export const suppressionsOf = (file: string, text: string): Array<Suppression> =>
  Array.filterMap(String.linesIterator(text), (line, i) => parse(file, i + 1, line))
