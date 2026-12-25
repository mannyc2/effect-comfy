/** What people set an input to, as one bar that they share: the more often, the wider. */
import { Array, Predicate, String } from "effect"
import type { Html } from "effect/ui/html"
import { jsonOf } from "../../value/json.ts"
import type { Field } from "./Data.ts"

const wordsOf = (value: unknown): string => {
  const words = Predicate.isString(value) ? String.trim(value) : jsonOf(value)
  return words === "" ? "empty" : words
}

/** How many letters fit into the bar on the narrowest sheet. */
const letters = 44

export const Ribbon = <M>(h: Html.H<M>, { key, set, usual, values }: Field) => {
  const shown = Array.reduce(values, 0, (sum, { count }) => sum + count)
  const roomOf = (count: number): number => (letters * count) / Math.max(1, set) - 2
  return h.ol
    .class("ribbon")
    .attr("aria-label", `What people set ${key} to`)
    .children(
      Array.map(values, ({ count, value }, index) =>
        h.li
          .key(`${index}`)
          .class("ribbon-part", value === usual && "is-usual")
          .style({ "--share": `${count}` })
          .attr("title", `${wordsOf(value)}, ${count} of ${set}`)
          .children(
            roomOf(count) >= Math.min(8, wordsOf(value).length) &&
              h.span.class("ribbon-value").children(wordsOf(value)),
            roomOf(count) >= Math.min(8, wordsOf(value).length) + `${count}`.length + 1 &&
              h.span.class("ribbon-count").children(`${count}`)
          )
      ),
      set > shown &&
        h.li
          .key("rest")
          .class("ribbon-part is-rest")
          .style({ "--share": `${set - shown}` })
          .attr("title", `Other values, ${set - shown} of ${set}`)
    )
}
