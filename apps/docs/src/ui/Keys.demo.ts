import { code, demo } from "../design/demo.ts"
import { oneOf } from "../design/knobs.ts"
import { Keys } from "./Keys.ts"

const last = oneOf("last", ["K", "Enter", "Esc"])

export const KeysDemo = demo<object>({
  name: "Keys",
  says: "Keys to press, each in a cap, as they are written on the keyboard.",
  code: code`Keys(h, ["Ctrl", ${last}])`,
  view: (h, { get }) => Keys(h, ["Ctrl", get(last)]),
  props: {}
})
