/**
 * How often each of a few values is used, as bars to pick one from. Numbers
 * stand side by side, and names lie under each other.
 */
import { Array, Predicate, String } from "effect"
import type { Html } from "effect/ui/html"
import type { Value } from "../data/Doc.ts"

export interface Bar {
  readonly value: Value
  readonly count: number
  /** What it leads to, such as how long a run takes with it. */
  readonly note?: string | undefined
}

const used = (count: number): string => `used ${count === 1 ? "once" : `${count} times`}`

export const Bars = <M>(
  h: Html.H<M>,
  options: {
    /** What is chosen, for those who hear the page. */
    readonly name: string
    readonly bars: ReadonlyArray<Bar>
    readonly value: Value | undefined
    readonly onPick: (value: Value) => M
  }
) => {
  const { bars, name, onPick, value } = options
  const most = Math.max(1, ...Array.map(bars, ({ count }) => count))
  const areNumbers = Array.every(bars, (bar) => Predicate.isNumber(bar.value))
  return h.div
    .class("bars", areNumbers ? "bars-up" : "bars-along")
    .attrs({ role: "group", "aria-label": name })
    .children(
      Array.map(bars, ({ count, note, value: own }) =>
        h.button
          .key(`${own}`)
          .class("bar")
          .attrs({
            type: "button",
            "aria-pressed": `${own === value}`,
            "aria-label": `${own}, ${used(count)}${note === undefined ? "" : `, ${note}`}`,
            "data-tip": String.capitalize(used(count))
          })
          .style({ "--share": `${count / most}` })
          .on("click", onPick(own))
          .children(
            h.span.class("bar-room").children(h.span.class("bar-fill")),
            h.span.class("bar-value").children(`${own}`),
            note !== undefined && h.span.class("bar-note").children(note)
          )
      )
    )
}
