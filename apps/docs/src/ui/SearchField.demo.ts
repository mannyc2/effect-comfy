import { code, demo } from "../design/demo.ts"
import { to, words, yesNo } from "../design/knobs.ts"
import { SearchField } from "./SearchField.ts"

const value = words("value", "")
const large = yesNo("large")
const filter = yesNo("filter")

export const SearchFieldDemo = demo<Parameters<typeof SearchField>[1]>({
  name: "SearchField",
  says: "Keeps what matches in a list beside it, with each letter. A `large` one is what its page is for.",
  code: code`SearchField(h, {
  name: "Find a name",
  placeholder: "A name, or a part of one",
  value: ${value},
  large: ${large},
  onType: (text) => Message.Typed({ text })
})`,
  view: (h, { get, take }) =>
    SearchField(h, {
      name: "Find a name",
      placeholder: "A name, or a part of one",
      value: get(value),
      large: get(large),
      onType: take(value, "Typed"),
      ...(get(filter) && { filters: [{ label: "Returns ComfyClient", onRemove: take(filter, "Removed")(false) }] })
    }),
  states: [
    { name: "Hover", under: "hover" },
    { name: "Focus", under: "focus", at: "input" },
    { name: "With text", settings: to(value, "upscale") },
    { name: "Large", settings: to(large, true) },
    { name: "With a filter", settings: { ...to(large, true), ...to(filter, true) } }
  ],
  isWide: true,
  props: {
    name: "What it finds, for those who hear the page.",
    value: "What is typed.",
    placeholder: "What can be typed, as an example.",
    large: "It is what the page is for.",
    onType: "The message for each change, and for an empty field.",
    filters: "What else is asked for, in the field before what is typed. Each has a message that takes it out.",
    onClear: "The message of the button that empties the field, if that is to take out the filters as well."
  },
  keys: [
    [["Esc"], "empties it"],
    [["\u{232b}"], "takes out the last filter, once nothing is typed"]
  ]
})
