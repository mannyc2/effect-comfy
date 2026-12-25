/** A number to type, or to step with the buttons and the arrow keys. */
import type { Html } from "effect/ui/html"
import { NumberField } from "effect/ui/kit"
import { Icon } from "./Icon.ts"

export const NumberBox = <M>(
  h: Html.H<M>,
  options: {
    /** What the number is, for those who hear the page. */
    readonly name: string
    readonly value: number
    readonly min?: number | undefined
    readonly max?: number | undefined
    readonly step?: number | undefined
    readonly onSet: (value: number) => M
  }
) => {
  const { max, min, name, onSet, step = 1, value } = options
  return NumberField(h, {
    key: name,
    props: {
      value,
      min,
      max,
      step,
      largeStep: step * 10,
      smallStep: step,
      locale: "en-US",
      format: { useGrouping: false, maximumFractionDigits: 6 }
    },
    onEmit: {
      Updated: ({ value: next }) => (next === null ? undefined : onSet(next)),
      Committed: () => undefined
    },
    view: (field) =>
      field
        .root(h.div.class("number"))
        .children(
          field
            .group(h.div.class("number-group field-box").attr("aria-label", name))
            .children(
              field.decrement({ element: h.button.class("number-step") }).children(Icon(h, "minus")),
              field.input(
                h.input.class("number-input").attrs({ "aria-label": name, size: `${Math.max(3, `${value}`.length)}` })
              ),
              field.increment({ element: h.button.class("number-step") }).children(Icon(h, "plus"))
            )
        )
  })
}
