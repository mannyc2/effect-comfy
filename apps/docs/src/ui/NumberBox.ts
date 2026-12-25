/** A number to type, or to step with the buttons and the arrow keys. */
import { type Html, HtmlKeyboard } from "effect/ui/html"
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
    /** What it lies in doesn't hear the keys that are pressed in it, so it says so. */
    readonly onEscape?: M | undefined
  }
) => {
  const { max, min, name, onEscape, onSet, step = 1, value } = options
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
      // Someone who leaves the field sets what it shows, so it shows all of the number.
      format: { useGrouping: false, maximumFractionDigits: 20 }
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
                h.input
                  .class("number-input")
                  .attrs({ "aria-label": name, size: `${Math.max(3, `${value}`.length)}` })
                  .on(
                    "keydown",
                    HtmlKeyboard.shortcuts(
                      onEscape === undefined ? [] : [{ key: "Escape", message: onEscape, whileTyping: true }]
                    )
                  )
              ),
              field.increment({ element: h.button.class("number-step") }).children(Icon(h, "plus"))
            )
        )
  })
}
