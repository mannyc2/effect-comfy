import { code, demo } from "../design/demo.ts"
import { oneOf } from "../design/knobs.ts"
import { Segments } from "./Segments.ts"

const value = oneOf("value", ["typescript", "json", "diff"])

export const SegmentsDemo = demo<Parameters<typeof Segments>[1]>({
  name: "Segments",
  says: "Two to four ways to see the same thing, all in sight, with one of them on. It changes the view at once. More than four, or longer names, are a `Choice`.",
  code: code`Segments(h, {
  name: "Written as",
  value: ${value},
  items: [
    { value: "typescript", label: "TypeScript" },
    { value: "json", label: "JSON" },
    { value: "diff", label: "Changes" }
  ],
  onPick: (value) => Message.PickedView({ value })
})`,
  view: (h, { get, take }) =>
    Segments(h, {
      name: "Written as",
      value: get(value),
      items: [
        { value: "typescript", label: "TypeScript" },
        { value: "json", label: "JSON" },
        { value: "diff", label: "Changes" }
      ],
      onPick: take(value, "PickedView")
    }),
  states: [
    { name: "Hover", under: "hover", at: ".segment:nth-child(2)" },
    { name: "Focus", under: "focus", at: ".segment" },
    { name: "On the canvas", isOnCanvas: true }
  ],
  room: 17.5,
  props: {
    name: "What is chosen, for those who hear the page.",
    value: "The one that is on.",
    items: "Each with its value, and its name of a word or two.",
    onPick: "The message for the one that was pressed. Pressing the one that is on sends nothing."
  },
  keys: [
    [["\u{2190}", "\u{2192}"], "go from one to the next"],
    [["Enter"], "turns on the one with the focus"]
  ]
})
