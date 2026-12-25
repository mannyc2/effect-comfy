import { code, demo } from "../design/demo.ts"
import { to, words, yesNo } from "../design/knobs.ts"
import { TextField } from "./TextField.ts"

const value = words("value", "http://127.0.0.1:8188")
const note = words("note", "ComfyUI prints it when it starts.")
const disabled = yesNo("disabled")

const problemOf = (address: string): string | undefined =>
  address === "" || URL.canParse(address) ? undefined : "This isn’t an address. It begins with http:// or https://."

export const TextFieldDemo = demo<Parameters<typeof TextField>[1]>({
  name: "TextField",
  says: "A line to type, with its label over it. A `problem` takes nothing away: the label, the note and what was typed stay. To find something in a list, take a `SearchField`.",
  code: code`TextField(h, {
  key: "address",
  type: "url",
  isCode: true,
  label: "Address of ComfyUI",
  value: ${value},
  note: ${note},
  problem: problemOf(address),
  disabled: ${disabled},
  onType: (text) => Message.TypedAddress({ text })
})`,
  view: (h, { get, key, take }) =>
    TextField(h, {
      key,
      type: "url",
      isCode: true,
      label: "Address of ComfyUI",
      value: get(value),
      note: get(note) === "" ? undefined : get(note),
      problem: problemOf(get(value)),
      placeholder: "http://127.0.0.1:8188",
      disabled: get(disabled),
      onType: take(value, "TypedAddress")
    }),
  states: [
    { name: "Focus", under: "focus", at: "input" },
    { name: "Empty", settings: to(value, "") },
    { name: "Wrong", settings: to(value, "127.0.0.1") },
    { name: "Disabled", settings: to(disabled, true) }
  ],
  isWide: true,
  props: {
    key: "Tells it from others in the same view.",
    label: "What it asks for.",
    value: "What it holds.",
    note: "What helps to answer it.",
    problem: "What is wrong with what it holds, and what to do about that. It is read aloud when it comes.",
    placeholder: "An answer as an example. It goes away with the first letter, so nothing that is needed is in it.",
    type: "`text`, `url` or `password`. A phone has another keyboard for each.",
    isCode: "It holds something for a program, such as an address.",
    disabled: "It can't be changed now.",
    autofocus: "It has the focus when the `Sheet` it is on opens, and not the cross.",
    onType: "The message for each change.",
    onEnter: "The message for the Enter key."
  }
})
