import { code, demo } from "../design/demo.ts"
import { to, words, yesNo } from "../design/knobs.ts"
import { SearchField } from "./SearchField.ts"

const value = words("value", "")
const large = yesNo("large")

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
      onType: take(value, "Typed")
    }),
  states: [
    { name: "Hover", under: "hover" },
    { name: "Focus", under: "focus", at: "input" },
    { name: "With text", settings: to(value, "upscale") },
    { name: "Large", settings: to(large, true) }
  ],
  isWide: true,
  props: {
    name: "What it finds, for those who hear the page.",
    value: "What is typed.",
    placeholder: "What can be typed, as an example.",
    large: "It is what the page is for.",
    onType: "The message for each change, and for an empty field."
  },
  keys: [[["Esc"], "empties it"]]
})
