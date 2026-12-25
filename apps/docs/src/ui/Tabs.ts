/** A few things in one place, each behind its name. A line under the names slides to the one that is open. */
import { Array, Predicate } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import * as Kit from "effect/ui/kit"

export interface Tab<M, R = never> {
  readonly value: string
  readonly name: string
  /** What tells it from the others. It has a line of its own in a column. */
  readonly note?: string | undefined
  readonly body: View.Content<M, R>
}

export const Tabs = <M, R = never>(
  h: Html.H<M>,
  options: {
    /** Tells it from others in the same view. */
    readonly key: string
    /** What the names are, for those who hear the page. */
    readonly name: string
    /** The one that is open. */
    readonly value: string
    readonly tabs: ReadonlyArray<Tab<M, R>>
    /** Names in a bar over what is open, the same in a box of its own, or in a column beside it. */
    readonly look?: "bar" | "box" | "column" | undefined
    /** What goes at the end of the names, such as a button that copies what is open. */
    readonly end?: View.Content<M, R> | undefined
    readonly onPick: (value: string) => M
  }
) => {
  const { end, key, look = "bar", name, onPick, tabs, value } = options
  return Kit.Tabs(h, {
    key,
    props: {
      value,
      tabs: Array.map(tabs, (tab) => ({ value: tab.value })),
      orientation: look === "column" ? "vertical" : "horizontal"
    },
    onEmit: { Selected: ({ value: picked }) => (Predicate.isString(picked) ? onPick(picked) : undefined) },
    view: (parts) =>
      parts.root(h.div.class("tabs", `tabs-${look}`)).children(
        h.div.class("tabs-head").children(
          parts.list(h.div.class("tabs-names").attr("aria-label", name)).children(
            Array.map(tabs, (tab) =>
              parts
                .tab({ element: h.button.key(tab.value).class("tab"), value: tab.value })
                .children(
                  h.span.class("tab-name").children(tab.name),
                  tab.note !== undefined && h.span.class("tab-note").children(tab.note)
                )
            ),
            parts.indicator(h.span.class("tabs-line"))
          ),
          end
        ),
        Array.map(tabs, (tab) =>
          parts.panel({ element: h.div.key(tab.value).class("tabs-body"), value: tab.value })?.children(tab.body)
        )
      )
  })
}
