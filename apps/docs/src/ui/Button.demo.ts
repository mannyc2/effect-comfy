import { code, demo } from "../design/demo.ts"
import { oneOf, to, words, yesNo } from "../design/knobs.ts"
import { Button } from "./Button.ts"

const look = oneOf("look", ["solid", "outline", "quiet", "word"])
const small = yesNo("small")
const busy = yesNo("busy")
const label = words("label", "Run it")
const disabled = yesNo("disabled")
const icon = oneOf("icon", ["none", "play"])

export const ButtonDemo = demo<Parameters<typeof Button>[1]>({
  name: "Button",
  says: "Does something here. A view has one `solid` button, for what the view is for. The others are `outline` or `quiet`, and one within text is a `word`. A `ButtonLink` looks the same, and leads to another page.",
  code: code`Button(h, {
  look: ${look},
  small: ${small},
  busy: ${busy},
  onPress: Message.ClickedRun()
}).children(${label})`,
  view: (h, { get, say }) =>
    Button(h, {
      look: get(look),
      small: get(small),
      busy: get(busy),
      disabled: get(disabled),
      icon: get(icon) === "play" ? "play" : undefined,
      onPress: say("ClickedRun")
    }).children(get(label)),
  states: [
    { name: "Hover", under: "hover" },
    { name: "Pressed", under: "active" },
    { name: "Focus", under: "focus" },
    { name: "Busy", settings: to(busy, true) },
    { name: "Disabled", settings: to(disabled, true) },
    { name: "With an icon", settings: to(icon, "play") },
    { name: "Outline", settings: to(look, "outline") },
    { name: "Quiet", settings: { ...to(look, "quiet"), ...to(label, "Reset") } },
    { name: "On the canvas", settings: { ...to(look, "outline"), ...to(small, true) }, isOnCanvas: true }
  ],
  props: {
    look: "How much it asks for: `solid`, `outline`, `quiet` or `word`.",
    small: "For a bar, or beside something it is about.",
    icon: "Goes before the words, and says the same as they do.",
    busy: "What it started is on its way. It keeps its words, its width and the focus, and presses do nothing. Say in a `Busy` what goes on.",
    disabled: "It can't be pressed now. Say beside it why, or leave it out.",
    onPress: "The message that a press sends."
  },
  keys: [
    [["Enter"], "presses it"],
    [["Space"], "presses it when the key comes up"]
  ]
})
