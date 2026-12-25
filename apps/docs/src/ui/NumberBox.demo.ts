import { code, demo } from "../design/demo.ts"
import { amount, to } from "../design/knobs.ts"
import { NumberBox } from "./NumberBox.ts"

const value = amount("value", 28, { min: 1, max: 100 })
const max = amount("max", 100, { min: 1 })
const step = amount("step", 1, { min: 1 })

export const NumberBoxDemo = demo<Parameters<typeof NumberBox>[1]>({
  name: "NumberBox",
  says: "A number to type, or to step. A step is as large as what makes a difference: 64 for the width of a picture, and 0.5 for how closely it follows the prompt.",
  code: code`NumberBox(h, {
  name: "Steps",
  value: ${value},
  min: 1,
  max: ${max},
  step: ${step},
  onSet: (value) => Message.SetSteps({ value })
})`,
  view: (h, { get, take }) =>
    NumberBox(h, {
      name: "Steps",
      value: get(value),
      min: 1,
      max: get(max),
      step: get(step),
      onSet: take(value, "SetSteps")
    }),
  states: [
    { name: "Hover", under: "hover", at: ".number-step:last-child" },
    { name: "Focus", under: "focus", at: "input" },
    { name: "At its least", settings: to(value, 1) },
    { name: "Long", settings: { ...to(value, 1_125_899_906), ...to(max, 9_999_999_999) } },
    { name: "On the canvas", isOnCanvas: true }
  ],
  props: {
    name: "What the number is, for those who hear the page.",
    value: "The number.",
    min: "The least it can be.",
    max: "The most it can be.",
    step: "How far a press goes.",
    onSet: "The message for a new number. Text that isn't one sends nothing.",
    onEscape: "The message for Escape, where what it lies in closes with it."
  },
  keys: [
    [["\u{2191}", "\u{2193}"], "go one step"],
    [["Shift", "\u{2191}"], "goes ten steps"],
    [["Home"], "goes to the least, and End to the most"]
  ]
})
