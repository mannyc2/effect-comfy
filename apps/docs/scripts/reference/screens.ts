/** What a command printed or wrote, with what would make it long left out. */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import type { Code } from "../../src/data/Doc.ts"
import { linesOf } from "../../src/engine/tokens.ts"
import { jsonOf } from "../../src/value/json.ts"
import { attempts, cut, isSmall, type Limits, story } from "./limits.ts"

const ellipsis = "\u{2026}"

/** How many characters a line has before it wraps. A value that is alone on its line may do that. */
const width = { one: 150, many: 72 }
/** How many lines there are. */
const longest = 24

const codeOf = (source: string): Code => ({ source, lines: linesOf(source, []) })

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** Whatever JSON says, on one line, or as `JSON.stringify` breaks it over lines with two spaces for each level. */
const print = (value: unknown, limits: Limits, indent: Option.Option<string>): string => {
  const { depth, items, keys } = limits
  if (depth === 0 && Predicate.isObjectKeyword(value)) {
    const whole = jsonOf(value)
    return isSmall(whole) ? whole : Array.isArray(value) ? `[${ellipsis}]` : `{${ellipsis}}`
  }
  const next = Option.map(indent, (before) => `${before}  `)
  const inner = { ...limits, depth: depth - 1 }
  const around = (open: string, close: string, parts: ReadonlyArray<string>) =>
    parts.length === 0
      ? `${open}${close}`
      : Option.match(Option.all({ indent, next }), {
          onNone: () => `${open}${Array.join(parts, ",")}${close}`,
          onSome: ({ indent: before, next: inside }) =>
            `${open}\n${inside}${Array.join(parts, `,\n${inside}`)}\n${before}${close}`
        })
  if (Array.isArray(value)) {
    return around("[", "]", [
      ...Array.map(value.slice(0, items), (each) => print(each, inner, next)),
      ...(value.length > items ? [ellipsis] : [])
    ])
  }
  if (Predicate.isObject(value)) {
    const members = Record.toEntries(value)
    return around("{", "}", [
      ...Array.map(
        members.slice(0, keys),
        ([key, each]) => `${jsonOf(key)}:${Option.isSome(indent) ? " " : ""}${print(each, inner, next)}`
      ),
      ...(members.length > keys ? [ellipsis] : [])
    ])
  }
  return jsonOf(Predicate.isString(value) ? cut(value, 44) : value)
}

/** With the first limits with which it fits. */
const fitted = (value: unknown, indent: Option.Option<string>, fits: (text: string) => boolean): string => {
  const texts = Array.map(attempts, (limits) => print(value, limits, indent))
  return Option.getOrElse(
    Array.findFirst(texts, (text) => fits(text)),
    () => texts.at(-1) ?? ""
  )
}

const lineCount = (text: string) => String.split(text, "\n").length

const pretty = (value: unknown) => fitted(value, Option.some(""), (text) => lineCount(text) <= longest)

/** What is on the screen after a command: a value as JSON, a value on each line, or words. */
export const screenOf = (printed: string): Code => {
  const lines = String.split(printed, "\n")
  const values = Array.map(lines, (line) => decode(line))
  if (Array.every(values, (value) => Option.isSome(value))) {
    return codeOf(
      Array.join(
        Array.map(story(Array.getSomes(values)), (each) =>
          Option.match(each, {
            onNone: () => ellipsis,
            onSome: (value) =>
              fitted(value, Option.none(), (text) => text.length <= (lines.length === 1 ? width.one : width.many))
          })
        ),
        "\n"
      )
    )
  }
  return Option.match(decode(printed), {
    onNone: () => ({ source: printed, lines: Array.map(lines, (text) => [{ text }]) }),
    onSome: (value) => codeOf(pretty(value))
  })
}

/** The beginning of a file. */
export const beginningOf = (text: string): Code => {
  const lines = String.split(String.trimEnd(text), "\n")
  return codeOf(
    Option.match(decode(text), {
      onNone: () =>
        lines.length <= longest ? Array.join(lines, "\n") : Array.join([...lines.slice(0, longest), ellipsis], "\n"),
      onSome: (value) => pretty(value)
    })
  )
}
