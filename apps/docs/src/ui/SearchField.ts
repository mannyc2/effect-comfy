/**
 * A field to find something by a part of its name. Escape empties it, and so
 * does the button in it. What else is asked for is in it as well, before what
 * is typed, and each such filter can be taken out again.
 */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import { onKey } from "./typing.ts"

export interface Filter<M> {
  /** What it asks for, such as `Returns ComfyClient`. */
  readonly label: string
  readonly onRemove: M
}

const FilterMark = <M>(h: Html.H<M>, { label, onRemove }: Filter<M>) =>
  h.span
    .key(`filter-${label}`)
    .class("search-filter")
    .children(
      label,
      h.button
        .attrs({ type: "button", "aria-label": `Remove ${label}` })
        .on("mousedown", () => undefined, { preventDefault: "always" })
        .on("click", onRemove)
        .children(Icon(h, "close"))
    )

export const SearchField = <M>(
  h: Html.H<M>,
  options: {
    /** What it finds, for those who hear the page. */
    readonly name: string
    readonly value: string
    readonly placeholder: string
    readonly large?: boolean
    readonly onType: (text: string) => M
    readonly filters?: ReadonlyArray<Filter<M>>
    /** The button is to take out the filters as well. */
    readonly onClear?: M
  }
) => {
  const { filters = [], large = false, name, onType, placeholder, value } = options
  const last = filters.at(-1)
  const input = h.input
    .attrs({
      type: "search",
      placeholder,
      "aria-label": name,
      autocomplete: "off",
      spellcheck: "false"
    })
    .value(value)
    .on("input", ({ value: text }) => onType(text))
  return h.div.class("search-field field-box", large && "is-large").children(
    h.label.children(
      Icon(h, "search"),
      Array.map(filters, (filter) => FilterMark(h, filter)),
      // What the field is in, such as a sheet, hears Escape only from an empty one.
      (value !== ""
        ? input.on("keydown", onKey("Escape", onType("")), { preventDefault: true })
        : last !== undefined
          ? input.on("keydown", onKey("Backspace", last.onRemove), { preventDefault: true })
          : input
      ).key("input")
    ),
    (value !== "" || last !== undefined) &&
      h.button
        .class("search-clear")
        .attrs({ type: "button", "aria-label": "Empty the field", tabindex: "-1" })
        // The cross goes away with the press, so the focus stays in the field.
        .on("mousedown", () => undefined, { preventDefault: "always" })
        .on("click", options.onClear ?? onType(""))
        .children(Icon(h, "close"))
  )
}
