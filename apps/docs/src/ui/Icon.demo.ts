import { Array } from "effect"
import { code, demo } from "../design/demo.ts"
import { oneOf } from "../design/knobs.ts"
import { Icon, iconNames } from "./Icon.ts"

const name = oneOf("name", ["play", ...Array.filter(iconNames, (each) => each !== "play")])

export const IconDemo = demo<object>({
  name: "Icon",
  says: "Of one line, as thick as the text beside it, on a grid of 20. An icon says what the words beside it say. Alone it is only for what many programs have an icon for.",
  code: code`Icon(h, ${name})`,
  view: (h, { get, take }) =>
    h.div.class("demo-icons").children(
      Array.map(iconNames, (each) =>
        h.button
          .key(each)
          .class("demo-icon", get(name) === each && "is-on")
          .attrs({ type: "button", "data-tip": each, "aria-label": each, "aria-pressed": `${get(name) === each}` })
          .on("click", take(name, "Picked")(each))
          .children(Icon(h, each))
      )
    ),
  isWide: true,
  props: {}
})
