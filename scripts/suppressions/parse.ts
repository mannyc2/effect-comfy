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

export interface Suppression {
  readonly file: string
  // Where it is, for the error; the ledger leaves it out so edits nearby do not change it.
  readonly line: number
  readonly directive: string
  readonly reason: string
}

interface Comment {
  // Where its `//` or `/*` is in the file.
  readonly start: number
  readonly block: boolean
  // The text after `//` up to the end of the line, or between `/*` and `*/`.
  readonly body: string
}

// TypeScript ends a block comment's line at each of JavaScript's line terminators.
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/u

// The words a regular expression can follow; after any other word, a `/` divides.
const BEFORE_REGEX = /^(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/u

const DISABLE = /^((?:es|ox)lint-disable(?:-next-line|-line)?)(?!\S)([\s\S]*)$/u
const EXPECT_ERROR_LINE = /^\/\/+\s*@ts-expect-error(.*)$/u
const EXPECT_ERROR_BLOCK = /^\s*[*/]*\s*@ts-expect-error(.*)$/u

/**
 * Every comment in `text`, found as a JavaScript lexer finds them: a `//` in
 * a string, a template literal or a regular expression starts none. Only a
 * parser knows whether a `/` divides or starts a regular expression; here it
 * divides after a value (a word other than a keyword, a literal, `)`, `]` or
 * `}`), which misreads `if (a) /b/.test(c)`, a form this repo does not write.
 */
const commentsOf = (text: string): Array<Comment> => {
  // Sticky, so each reads from where the lexer is. A line comment, a string
  // and a regular expression end at a line terminator; a template does not.
  const lineComment = /[^\n\r\u2028\u2029]*/uy
  const blockComment = /[\s\S]*?(?=\*\/|$)/uy
  const doubleQuoted = /(?:[^"\\\n\r]|\\(?:\r\n|[\s\S]))*"?/uy
  const singleQuoted = /(?:[^'\\\n\r]|\\(?:\r\n|[\s\S]))*'?/uy
  // Up to the closing backtick, or the `${` of a substitution.
  const templatePart = /(?:[^`\\$]|\\[\s\S]|\$(?!\{))*(?:`|\$\{)?/uy
  const regex =
    /(?:[^\\/[\n\r\u2028\u2029]|\\[^\n\r\u2028\u2029]|\[(?:[^\\\]\n\r\u2028\u2029]|\\[^\n\r\u2028\u2029])*\]?)*\/?[\p{ID_Continue}$]*/uy
  const word = /[\p{ID_Continue}$\u200C\u200D]+/uy
  const space = /\s+/uy
  const read = (pattern: RegExp, from: number): string => {
    pattern.lastIndex = from
    return pattern.exec(text)?.[0] ?? ""
  }

  const comments: Array<Comment> = []
  // For each template literal the lexer is in a substitution of, the braces open outside it.
  const templates: Array<number> = []
  let braces = 0
  let inTemplate = false
  // Whether a `/` here divides rather than starting a regular expression.
  let divides = false
  // A `#!` line is a comment only at the very start of a file.
  let i = String.startsWith("#!")(text) ? read(lineComment, 0).length : 0
  while (i < text.length) {
    const char = String.slice(i, i + 1)(text)
    const pair = String.slice(i, i + 2)(text)
    const name = read(word, i)
    const gap = read(space, i)
    if (inTemplate) {
      const part = read(templatePart, i)
      i += part.length
      inTemplate = false
      divides = !String.endsWith("${")(part)
      if (!divides) {
        templates.push(braces)
        braces = 0
      }
    } else if (pair === "//" || pair === "/*") {
      const block = pair === "/*"
      const body = read(block ? blockComment : lineComment, i + 2)
      comments.push({ start: i, block, body })
      i += body.length + (block ? 4 : 2)
    } else if (char === '"' || char === "'") {
      i += 1 + read(char === '"' ? doubleQuoted : singleQuoted, i + 1).length
      divides = true
    } else if (char === "`") {
      i += 1
      inTemplate = true
    } else if (char === "/" && !divides) {
      i += 1 + read(regex, i + 1).length
      divides = true
    } else if (char === "}" && braces === 0 && templates.length > 0) {
      braces = templates.pop() ?? 0
      i += 1
      inTemplate = true
    } else if (name !== "") {
      i += name.length
      divides = !BEFORE_REGEX.test(name)
    } else if (gap !== "") {
      i += gap.length
    } else if (pair === "++" || pair === "--") {
      // `a++ / b` still divides.
      i += 2
    } else {
      braces += char === "{" ? 1 : char === "}" ? -1 : 0
      divides = char === ")" || char === "]" || char === "}"
      i += 1
    }
  }
  return comments
}

/**
 * The line `offset` is on, counted as oxlint and editors count lines: `\n`,
 * `\r\n` and `\r` end one, U+2028 and U+2029 do not.
 */
const lineAt = (text: string, offset: number): number =>
  1 + Array.fromIterable(String.matchAll(/\r\n?|\n/gu)(String.slice(0, offset)(text))).length

/** A block comment's lines as one line, without the `*` that starts each line after the first. */
const oneLine = (body: string): string => {
  const lines = Array.map(String.split(body, LINE_BREAK), (line, n) =>
    n === 0 ? line : String.replace(/^\s*\*/u, "")(line)
  )
  return String.trim(String.replace(/\s+/gu, " ")(Array.join(lines, " ")))
}

const suppressionOf = (file: string, text: string, comment: Comment): Result.Result<Suppression, void> => {
  const { start, block, body } = comment
  const trimmed = String.trimStart(body)
  const disable = String.match(DISABLE)(trimmed)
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
  return Option.match(String.match(block ? EXPECT_ERROR_BLOCK : EXPECT_ERROR_LINE)(last), {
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

/** Every suppression in a file, with its line number. */
export const suppressionsOf = (file: string, text: string): Array<Suppression> =>
  Array.filterMap(commentsOf(text), (comment) => suppressionOf(file, text, comment))
