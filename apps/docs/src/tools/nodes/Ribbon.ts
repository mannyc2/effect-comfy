/** What people set an input to, as one bar that they share: the more often, the wider. Under it is what has no room in it. */
import { Array, Predicate, String } from "effect"
import type { Html } from "effect/ui/html"
import { listed } from "../../describe/summary.ts"
import { jsonOf } from "../../value/json.ts"
import type { Field } from "./Data.ts"

const wordsOf = (value: unknown): string => {
  const words = Predicate.isString(value) ? String.trim(value) : jsonOf(value)
  return words === "" ? "empty" : words
}

/** How many letters fit into the bar on the narrowest sheet. */
const letters = 44

/** What of a value the bar can say, by how wide its part of it is. */
const saysOf = ({ count, value }: Field["values"][number], set: number) => {
  const room = (letters * count) / Math.max(1, set) - 2
  const least = Math.min(8, wordsOf(value).length)
  return { hasValue: room >= least, hasCount: room >= least + `${count}`.length + 1 }
}

const times = (count: number): string => (count === 1 ? "once" : `${count} times`)
const cut = (words: string): string => (words.length > 40 ? `${String.takeLeft(words, 39)}…` : words)

/** What the bar has no room for, in a sentence. */
export const unsaid = ({ set, values }: Pick<Field, "set" | "values">): string | undefined => {
  const others = set - Array.reduce(values, 0, (sum, { count }) => sum + count)
  const parts = [
    ...Array.map(
      Array.filter(values, (each) => !saysOf(each, set).hasCount),
      ({ count, value }) => `${cut(wordsOf(value))} ${times(count)}`
    ),
    ...(others > 0 ? [`something else ${times(others)}`] : [])
  ]
  return parts.length === 0 ? undefined : `And ${listed(parts)}.`
}

export const Ribbon = <M>(h: Html.H<M>, field: Field) => {
  const { key, set, usual, values } = field
  const shown = Array.reduce(values, 0, (sum, { count }) => sum + count)
  const rest = unsaid(field)
  return [
    h.ol
      .key("ribbon")
      .class("ribbon")
      .attr("aria-label", `What people set ${key} to`)
      .children(
        Array.map(values, (each, index) => {
          const { count, value } = each
          const { hasCount, hasValue } = saysOf(each, set)
          return h.li
            .key(`${index}`)
            .class("ribbon-part", value === usual && "is-usual")
            .style({ "--share": `${count}` })
            .attr("aria-hidden", hasValue ? undefined : "true")
            .children(
              hasValue && h.span.class("ribbon-value").children(wordsOf(value)),
              hasCount && h.span.class("ribbon-count").children(`${count}`)
            )
        }),
        set > shown &&
          h.li
            .key("rest")
            .class("ribbon-part is-rest")
            .style({ "--share": `${set - shown}` })
            .attr("aria-hidden", "true")
      ),
    rest !== undefined && h.p.key("ribbon-rest").class("taken-text").children(rest)
  ]
}
