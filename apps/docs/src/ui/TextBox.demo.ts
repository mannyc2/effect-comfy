import { code, demo } from "../design/demo.ts"
import { to, words } from "../design/knobs.ts"
import { TextBox } from "./TextBox.ts"

const value = words("value", "a spiral galaxy in a corked bottle")

export const TextBoxDemo = demo<Parameters<typeof TextBox>[1]>({
  name: "TextBox",
  says: "Text of more than a line, such as a prompt. It grows with what is typed, up to a point, and then scrolls.",
  code: code`TextBox(h, {
  name: "Prompt",
  value: ${value},
  onSet: (text) => Message.WrotePrompt({ text })
})`,
  view: (h, { get, take }) => TextBox(h, { name: "Prompt", value: get(value), onSet: take(value, "WrotePrompt") }),
  states: [
    { name: "Hover", under: "hover" },
    { name: "Focus", under: "focus" },
    { name: "Empty", settings: to(value, "") }
  ],
  isWide: true,
  props: {
    name: "What is written in it, for those who hear the page.",
    value: "What it holds.",
    onSet: "The message for each change.",
    onEnter: "The message for the Enter key. A new line then takes Shift with it."
  }
})
