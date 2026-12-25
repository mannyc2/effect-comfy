/** A question with a few answers, each long enough to need a line of its own. */
import { Array, Predicate } from "effect"
import type { Html } from "effect/ui/html"
import { RadioGroup } from "effect/ui/kit"

export const Ways = <M>(
  h: Html.H<M>,
  options: {
    /** Tells it from others in the same view. */
    readonly key: string
    readonly asks: string
    readonly value: string
    readonly items: ReadonlyArray<{
      readonly value: string
      readonly label: string
      /** What comes of it. */
      readonly note?: string | undefined
      /** It can't be chosen now. Its note says why. */
      readonly disabled?: boolean | undefined
    }>
    readonly onPick: (value: string) => M
  }
) => {
  const id = `ways-${options.key}`
  return h.div.class("ways").children(
    h.p.class("ways-asks").attr("id", id).children(options.asks),
    RadioGroup(h, {
      key: options.key,
      props: {
        value: options.value,
        items: Array.map(options.items, ({ disabled = false, value }) => ({ value, disabled }))
      },
      onEmit: { Picked: ({ value }) => (Predicate.isString(value) ? options.onPick(value) : undefined) },
      view: (group) =>
        group
          .root(h.div.class("ways-all").attr("aria-labelledby", id))
          .children(
            Array.map(options.items, ({ label, note, value }) =>
              group
                .radio({ element: h.button.class("way"), value })
                .children(
                  h.span.class("way-dot").attr("aria-hidden", "true"),
                  h.span.class("way-name").children(label),
                  note !== undefined && h.span.class("way-note").children(note)
                )
            )
          )
    })
  )
}
