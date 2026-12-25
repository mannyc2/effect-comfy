import { code, demo } from "../design/demo.ts"
import { oneOf, to } from "../design/knobs.ts"
import { Ways } from "./Ways.ts"

const value = oneOf("value", ["here", "there", "pool"])

export const WaysDemo = demo<Parameters<typeof Ways>[1]>({
  name: "Ways",
  says: "A question whose answers need a line each, since someone has to weigh them. Where the names are enough, take `Segments` or a `Choice`.",
  code: code`Ways(h, {
  key: "where",
  asks: "Where does it run?",
  value: ${value},
  items: [
    {
      value: "here",
      label: "On this computer",
      note: "ComfyUI at port 8188"
    },
    there,
    pool
  ],
  onPick: (value) => Message.PickedWay({ value })
})`,
  view: (h, { get, key, take }) =>
    Ways(h, {
      key,
      asks: "Where does it run?",
      value: get(value),
      items: [
        { value: "here", label: "On this computer", note: "ComfyUI at port 8188" },
        { value: "there", label: "On another one", note: "By its address" },
        { value: "pool", label: "On a pool of them", note: "Needs two or more", disabled: true }
      ],
      onPick: take(value, "PickedWay")
    }),
  states: [
    { name: "Hover", under: "hover", at: ".way:nth-child(2)" },
    { name: "Focus", settings: to(value, "there"), under: "focus", at: ".way:nth-child(2)" }
  ],
  isWide: true,
  props: {
    key: "Tells it from others in the same view.",
    asks: "The question.",
    value: "The answer that is chosen.",
    items: "The answers. A note says what comes of one, or why it is `disabled`.",
    onPick: "The message for the one that was picked."
  },
  keys: [[["\u{2191}", "\u{2193}"], "pick the one before and the next one"]]
})
