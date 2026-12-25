import { code, demo } from "../design/demo.ts"
import { to, words, yesNo } from "../design/knobs.ts"
import { OnOff } from "./OnOff.ts"

const on = yesNo("on", true)
const isFixed = yesNo("isFixed")
const label = words("label", "Show notes")

export const OnOffDemo = demo<Parameters<typeof OnOff>[1]>({
  name: "OnOff",
  says: "Something that is on or off, and that takes effect at once. The label says what is so while it is on, and doesn't change.",
  code: code`OnOff(h, {
  label: ${label},
  on: ${on},
  isFixed: ${isFixed},
  onSet: (on) => Message.SetNotes({ on })
})`,
  view: (h, { get, take }) =>
    OnOff(h, { label: get(label), on: get(on), isFixed: get(isFixed), onSet: take(on, "SetNotes") }),
  states: [
    { name: "Off", settings: to(on, false) },
    { name: "Hover", settings: to(on, false), under: "hover", at: ".onoff-track" },
    { name: "Focus", under: "focus", at: ".onoff-track" },
    { name: "Fixed", settings: to(isFixed, true) },
    { name: "On the canvas", isOnCanvas: true }
  ],
  props: {
    label: "What is so while it is on.",
    name: "What it is, for those who hear the page, where the label doesn’t say it, such as `On`.",
    on: "Whether it is on.",
    isFixed: "It has to stay as it is for now.",
    onSet: "The message for what it was set to."
  },
  keys: [[["Space"], "turns it on or off"]]
})
