/** A comment above a declaration, taken apart: its text, its tags and the examples in it. */
import { Array, Option, String } from "effect"

export interface Example {
  readonly title: string
  readonly code: string
}

export interface Comment {
  /** Markdown, without the examples. */
  readonly text: string
  readonly examples: ReadonlyArray<Example>
  readonly since: Option.Option<string>
  readonly category: Option.Option<string>
  readonly isInternal: boolean
}

const tagOf = (text: string, tag: string) =>
  Option.flatMapNullishOr(String.match(text, new RegExp(`^@${tag} (.+)$`, "m")), ([, value]) => value)

// `**Example** (What it shows)` over a fence, as Effect writes them.
const example = /^\*\*Example\*\* \(([\s\S]+?)\)\n\n```ts[^\n]*\n([\s\S]*?)\n```$/gm

/** Reads the text of a comment, with its stars. The compiler can give the line comments above it as well. */
export const readComment = (raw: string): Comment => {
  const lines = String.split(String.replace(raw, /^(?:\s*\/\/[^\n]*\n)*\s*\/\*\*|\*\/$/g, ""), "\n")
  const body = String.trim(
    Array.join(
      Array.map(lines, (line) => String.replace(line, /^\s*\* ?/, "")),
      "\n"
    )
  )
  const tagged = Option.getOrElse(String.search(body, /^@\w+/m), () => body.length)
  const text = String.trim(String.slice(body, 0, tagged))
  return {
    text: String.replaceAll(String.trim(String.replace(text, example, "")), /\n{3,}/g, "\n\n"),
    examples: Array.map(Array.fromIterable(String.matchAll(text, example)), ([, title = "", code = ""]) => ({
      title: String.replaceAll(title, /\s+/g, " "),
      code
    })),
    since: tagOf(body, "since"),
    category: tagOf(body, "category"),
    isInternal: /^@internal\b/m.test(body)
  }
}
