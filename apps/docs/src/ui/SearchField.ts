/** A field to find something by a part of its name. Escape empties it, and so does the button in it. */
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import { onKey } from "./typing.ts"

export const SearchField = <M>(
  h: Html.H<M>,
  options: {
    /** What it finds, for those who hear the page. */
    readonly name: string
    readonly value: string
    readonly placeholder: string
    readonly large?: boolean
    readonly onType: (text: string) => M
  }
) => {
  const { large = false, name, onType, placeholder, value } = options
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
      // What the field is in, such as a sheet, hears Escape only from an empty one.
      value === "" ? input : input.on("keydown", onKey("Escape", onType("")), { preventDefault: true })
    ),
    value !== "" &&
      h.button
        .class("search-clear")
        .attrs({ type: "button", "aria-label": "Empty the field", tabindex: "-1" })
        // The cross goes away with the press, so the focus stays in the field.
        .on("mousedown", () => undefined, { preventDefault: "always" })
        .on("click", onType(""))
        .children(Icon(h, "close"))
  )
}
