import { code, demo } from "../design/demo.ts"
import { words } from "../design/knobs.ts"
import { Fold } from "./Fold.ts"

const label = words("words", "How to answer each of them")

export const FoldDemo = demo<Parameters<typeof Fold>[1]>({
  name: "Fold",
  says: "Something that most can do without, under words that say what it is. It opens in the page, and the browser finds words in it. A `Peek` opens over the page, and a `Sheet` is for something to do.",
  code: code`Fold(h, {
  words: ${label},
  content: h.p("Match them by their tag, and the compiler says which are left.")
})`,
  view: (h, { get }) =>
    Fold(h, {
      words: get(label),
      content: h.p("Match them by their tag, and the compiler says which are left.")
    }),
  states: [
    { name: "Hover", under: "hover", at: "summary" },
    { name: "Focus", under: "focus", at: "summary" }
  ],
  isWide: true,
  props: {
    words: "What is under them.",
    content: "What they open."
  },
  keys: [[["Enter"], "opens and closes it"]]
})
