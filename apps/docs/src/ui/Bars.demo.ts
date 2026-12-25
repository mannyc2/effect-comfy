import { code, demo } from "../design/demo.ts"
import { amount, oneOf, to } from "../design/knobs.ts"
import { type Bar, Bars } from "./Bars.ts"

const steps: ReadonlyArray<Bar> = [
  { value: 4, count: 31, note: "2 s" },
  { value: 8, count: 24, note: "4 s" },
  { value: 20, count: 64, note: "9 s" },
  { value: 28, count: 40, note: "12 s" },
  { value: 30, count: 22, note: "13 s" },
  { value: 50, count: 6, note: "21 s" }
]
const samplers: ReadonlyArray<Bar> = [
  { value: "euler", count: 142 },
  { value: "res_multistep", count: 57 },
  { value: "dpmpp_2m", count: 38 },
  { value: "uni_pc", count: 21 }
]
const bars = oneOf("bars", ["steps", "samplers"], { areNames: true })
const value = amount("value", 28, { min: 4, max: 50 })

export const BarsDemo = demo<Parameters<typeof Bars>[1]>({
  name: "Bars",
  says: "What others have set something to, as bars to pick a value from. Numbers stand side by side, and names lie under each other. The dearest thing to know about a value goes under it, such as how long a run takes.",
  code: code`Bars(h, {
  name: "Steps",
  bars: ${bars},
  value: ${value},
  onPick: (value) => Message.PickedSteps({ value })
})`,
  view: (h, { get, take }) =>
    Bars(h, {
      name: "Steps",
      bars: get(bars) === "steps" ? steps : samplers,
      value: get(bars) === "steps" ? get(value) : "euler",
      onPick: take(value, "PickedSteps")
    }),
  states: [
    { name: "Hover", under: "hover", at: ".bar:nth-child(3)" },
    { name: "Focus", under: "focus", at: ".bar:nth-child(3)" },
    { name: "Names", settings: to(bars, "samplers") }
  ],
  isWide: true,
  props: {
    name: "What is chosen, for those who hear the page.",
    bars: "Each with its value and how often it is used, and with a note on what it leads to.",
    value: "The one that is chosen, if it is one of them.",
    onPick: "The message for the one that was pressed."
  }
})
