/**
 * Reads the lint and type suppressions out of a file's text, for
 * `scripts/suppressions.ts`. Kept apart from that script, which runs on
 * import, so the parsing can be tested.
 *
 * A comment holds a directive where the tools that honour it look, wherever on
 * its line the comment starts:
 *
 * - oxlint: `oxlint-disable`, `oxlint-disable-line` or
 *   `oxlint-disable-next-line`, or the same with `eslint-`, first in a `//`
 *   or `/*` comment after any whitespace (`///` and `/**` hide it). Its rules
 *   end at ` -- `, and the reason follows, across the lines of a block comment.
 * - TypeScript: `@ts-expect-error` after `//` or more slashes, or on the last
 *   line of a block comment after any `/` and `*` (`/** @ts-expect-error why *\/`).
 *   The reason is the rest of that line.
 */
import { Array, Option, Result, String } from "effect"
import { type Comment, parseSync } from "oxc-parser"

export interface Suppression {
  readonly file: string
  // Where it is, for the error; the ledger leaves it out so edits nearby do not change it.
  readonly line: number
  readonly directive: string
  readonly reason: string
}

// TypeScript ends a block comment's line at each of JavaScript's line terminators.
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/u

const DISABLE = /^((?:es|ox)lint-disable(?:-next-line|-line)?)(?!\S)([\s\S]*)$/u
const EXPECT_ERROR_LINE = /^\/\/+\s*@ts-expect-error(.*)$/u
const EXPECT_ERROR_BLOCK = /^\s*[*/]*\s*@ts-expect-error(.*)$/u

/**
 * The line `offset` is on, counted as oxlint and editors count lines: `\n`,
 * `\r\n` and `\r` end one, U+2028 and U+2029 do not.
 */
const lineAt = (text: string, offset: number): number =>
  1 + Array.fromIterable(String.matchAll(String.slice(text, 0, offset), /\r\n?|\n/gu)).length

/** A block comment's lines as one line, without the `*` that starts each line after the first. */
const oneLine = (body: string): string => {
  const lines = Array.map(String.split(body, LINE_BREAK), (line, n) =>
    n === 0 ? line : String.replace(line, /^\s*\*/u, "")
  )
  return String.trim(String.replace(Array.join(lines, " "), /\s+/gu, " "))
}

const suppressionOf = (file: string, text: string, comment: Comment): Result.Result<Suppression, void> => {
  const { start, value: body } = comment
  const block = comment.type === "Block"
  const trimmed = String.trimStart(body)
  const disable = String.match(trimmed, DISABLE)
  if (Option.isSome(disable)) {
    const [, directive = "", tail = ""] = disable.value
    const [rules, ...reason] = String.split(` ${oneLine(tail)} `, " -- ")
    return Result.succeed({
      file,
      line: lineAt(text, start + 2 + body.length - trimmed.length),
      directive: String.trim(`${directive} ${String.trim(rules)}`),
      reason: String.trim(Array.join(reason, " -- "))
    })
  }
  const opened = `${block ? "/*" : "//"}${body}`
  const last = Array.lastNonEmpty(String.split(opened, LINE_BREAK))
  return Option.match(String.match(last, block ? EXPECT_ERROR_BLOCK : EXPECT_ERROR_LINE), {
    onNone: () => Result.failVoid,
    onSome: ([, reason = ""]) =>
      Result.succeed({
        file,
        line: lineAt(text, start + opened.length - last.length),
        directive: "@ts-expect-error",
        reason: String.trim(reason)
      })
  })
}

/**
 * Every suppression in a file, with its line number. Fails with what is wrong
 * when the file does not parse: the parser then gives no comments, and the
 * ledger would lose the file's suppressions.
 */
export const suppressionsOf = (file: string, text: string): Result.Result<Array<Suppression>, string> => {
  const { comments, errors } = parseSync(file, text)
  return Option.match(Array.head(errors), {
    onNone: () => Result.succeed(Array.filterMap(comments, (comment) => suppressionOf(file, text, comment))),
    onSome: ({ message }) => Result.fail(`${file} does not parse: ${message}`)
  })
}
