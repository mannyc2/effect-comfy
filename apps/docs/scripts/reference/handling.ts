/** Code that answers the errors of an effect, for a reader to start from. */
import { Array, Option } from "effect"
import type { Code } from "../../src/data/Doc.ts"
import type { Channels } from "../../src/reference/Data.ts"
import { linesOf, type Mark } from "../../src/engine/tokens.ts"
import type { Entry } from "./exports.ts"

const ellipsis = "\u{2026}"

/** The fields of an error that its handler has, by their names. */
const fieldsOf = (entry: Entry): ReadonlyArray<string> =>
  Array.filter(
    Array.flatMap(entry.has, ({ fields }) => Array.map(fields, ({ name }) => name)),
    (name) => /^\w+$/.test(name)
  )

const longest = 3

/** How many characters a line of code has on a page. */
const width = 62

/** A function of the first fields of an error. */
const handler = (entry: Entry): string => {
  const fields = fieldsOf(entry).slice(0, longest)
  return `${fields.length === 0 ? "()" : `({ ${Array.join(fields, ", ")} })`} => ${ellipsis}`
}

export const makeHandling = (entries: ReadonlyArray<Entry>) => {
  const errors = new Map(
    Array.flatMap(entries, (entry) => (entry.kind === "error" ? [[entry.to, entry] as const] : []))
  )
  /** All of them at once. A layer or a result has no such function. */
  return ({ _tag, fails }: Channels): Option.Option<Code> => {
    const own = Array.flatMap(fails.names, (to) => Option.toArray(Option.fromNullishOr(errors.get(to))))
    if (own.length === 0 || _tag === "Layer" || _tag === "Result") {
      return Option.none()
    }
    const marks: Array<Mark> = []
    let source = `${_tag}.catchTags({\n`
    for (const [index, entry] of own.entries()) {
      const start = source.length + 2
      marks.push({ start, end: start + entry.name.length, token: { to: entry.to } })
      source += `  ${entry.name}: ${handler(entry)}${index === own.length - 1 ? "" : ","}\n`
    }
    source += "})"
    return Option.some({ source, lines: linesOf(source, marks) })
  }
}

/** The errors that one wraps in its `reason`, such as `ComfyRequestError`'s. */
export const reasonsOf = (entry: Entry): ReadonlyArray<string> =>
  entry.kind === "error"
    ? Array.flatMap(entry.has, ({ fields }) =>
        Array.flatMap(fields, ({ name, type }) =>
          name === "reason" ? Array.flatMap(type, ({ to }) => (to === undefined ? [] : [to])) : []
        )
      )
    : []

/** One error by itself, or one reason of the error that wraps it. */
export const makeCatching =
  (entries: ReadonlyArray<Entry>) =>
  (entry: Entry): Code => {
    const wrapper = Array.findFirst(entries, (each) => Array.contains(reasonsOf(each), entry.to))
    const call = Option.match(wrapper, { onNone: () => "Effect.catchTag", onSome: () => "Effect.catchReason" })
    const names = Array.map([...Option.toArray(wrapper), entry], ({ name }) => `"${name}"`)
    const parts = [...names, handler(entry)]
    const line = `${call}(${Array.join(parts, ", ")})`
    const source = line.length <= width ? line : `${call}(\n  ${Array.join(parts, ",\n  ")}\n)`
    return { source, lines: linesOf(source, []) }
  }
