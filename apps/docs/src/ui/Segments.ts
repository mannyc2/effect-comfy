/** A few ways to see the same thing, one of them on. */
import { Array, Option } from "effect"
import { ToggleGroup } from "effect/ui/kit"
import type { Html } from "effect/ui/html"

export const Segments = <M>(
  h: Html.H<M>,
  options: {
    /** What is chosen, for those who hear the page. */
    readonly name: string
    readonly value: string
    readonly items: ReadonlyArray<{ readonly value: string; readonly label: string }>
    readonly onPick: (value: string) => M
  }
) =>
  ToggleGroup(h, {
    key: options.name,
    props: { value: [options.value], items: Array.map(options.items, ({ value }) => ({ value })) },
    // Pressing the one that is on leaves it on.
    onEmit: ({ value }) => Option.getOrUndefined(Option.map(Array.head(value), (picked) => options.onPick(picked))),
    view: (group) =>
      group
        .root(h.div.class("segments").attr("aria-label", options.name))
        .children(
          Array.map(options.items, ({ label, value }) =>
            group.item({ element: h.button.class("segment"), value }).children(label)
          )
        )
  })
