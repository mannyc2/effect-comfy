import { code, demo } from "../design/demo.ts"
import { words } from "../design/knobs.ts"
import { Goes } from "./Goes.ts"

const label = words("words", "Follow a run")

export const GoesDemo = demo<object>({
  name: "Goes",
  says: "An arrow after the name of another page, on a card or a row that is one link to it. Words with the line of a link need none.",
  code: code`h.a.attr("href", "/guides/follow-a-run").children(
  h.strong(${label}, Goes(h))
)`,
  view: (h, { get }) =>
    h.a
      .class("goes-from")
      .attr("href", "#Goes")
      .children(h.strong(get(label), Goes(h))),
  states: [{ name: "Hover", under: "hover" }],
  props: {}
})
