import { code, demo } from "../design/demo.ts"
import { oneOf, to, words, yesNo } from "../design/knobs.ts"
import { IconButton } from "./IconButton.ts"

const icon = oneOf("icon", ["fit", "close", "undo", "copy", "search"])
const name = words("name", "Fit to the window")
const small = yesNo("small")
const disabled = yesNo("disabled")
const busy = yesNo("busy")

export const IconButtonDemo = demo<Parameters<typeof IconButton>[1]>({
  name: "IconButton",
  says: "For a place with room for an icon only, and only for what many programs have an icon for. Its name is read aloud, and `Tips` shows it beside the pointer. With room for words, take a `Button`.",
  code: code`IconButton(h, {
  icon: ${icon},
  name: ${name},
  small: ${small},
  disabled: ${disabled},
  busy: ${busy},
  onPress: Message.ClickedFit()
})`,
  view: (h, { get, say }) =>
    IconButton(h, {
      icon: get(icon),
      name: get(name),
      small: get(small),
      disabled: get(disabled),
      busy: get(busy),
      onPress: say("ClickedFit")
    }),
  states: [
    { name: "Hover", under: "hover" },
    { name: "Pressed", under: "active" },
    { name: "Focus", under: "focus" },
    { name: "Disabled", settings: to(disabled, true) },
    { name: "Small", settings: to(small, true) },
    { name: "On the canvas", isOnCanvas: true }
  ],
  props: {
    icon: "One of the names under `Icon`.",
    name: "What a press does, such as `Copy the code`.",
    small: "For a bar whose other buttons are small.",
    disabled: "It can't be pressed now.",
    busy: "It is at what it does. It keeps the focus, and presses do nothing.",
    onPress: "The message that a press sends."
  }
})
