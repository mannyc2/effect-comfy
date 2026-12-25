import { Array } from "effect"
import { code, demo } from "../design/demo.ts"
import { words } from "../design/knobs.ts"
import { iconButton } from "./IconButton.ts"
import { Icon, type IconName } from "./Icon.ts"

const tip = words("data-tip", "Fit to the window")
const others: ReadonlyArray<readonly [IconName, string]> = [
  ["plus", "Larger"],
  ["minus", "Smaller"]
]

export const TipsDemo = demo<object>({
  name: "Tips",
  says: "Shows the words of `data-tip` beside what has them: at once for the keyboard, and after a moment for a pointer. It is one part of the whole page, so there is nothing to put beside a button. Words that someone needs are in the page and not in a tip, since a finger can't ask for one.",
  code: code`h.button
  .attrs({
    "aria-label": "Fit to the window",
    "data-tip": ${tip}
  })
  .children(Icon(h, "fit"))`,
  view: (h, { get, say }) =>
    h.div.class("demo-row").children(
      iconButton(h, { name: get(tip) })
        .on("click", say("Clicked"))
        .children(Icon(h, "fit")),
      Array.map(others, ([icon, name]) =>
        iconButton(h, { name }).key(name).on("click", say("Clicked")).children(Icon(h, icon))
      )
    ),
  props: {},
  keys: [[["Esc"], "takes the tip away"]]
})
