import { code, demo } from "../design/demo.ts"
import { oneOf, to, words } from "../design/knobs.ts"
import { Heading } from "./Heading.ts"

const level = oneOf("level", ["2", "3", "4"], { areNames: true })
const label = words("words", "Follow a run")

export const HeadingDemo = demo<Parameters<typeof Heading>[1]>({
  name: "Heading",
  says: "A heading that is a link to its own place, for someone to pass on. The sign for that comes with the pointer or the focus, and takes no room.",
  code: code`Heading(h, {
  level: ${level},
  id: "follow-a-run",
  words: ${label}
})`,
  view: (h, { get }) =>
    Heading(h, {
      level: get(level) === "2" ? 2 : get(level) === "3" ? 3 : 4,
      // Its own place on this page, so that a press leads nowhere else.
      id: "heading",
      words: get(label)
    }),
  states: [
    { name: "Hover", under: "hover" },
    { name: "Focus", under: "focus", at: "a" },
    { name: "Level 3", settings: to(level, "3") }
  ],
  room: 13,
  props: {
    level: "Its level under the title of the page: 2, 3 or 4.",
    id: "The part of the page that it begins, as in the page's address.",
    words: "The heading.",
    link: "Names its link, for what gives it the focus."
  }
})
