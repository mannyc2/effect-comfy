import { code, demo } from "../design/demo.ts"
import { words } from "../design/knobs.ts"
import { Button } from "./Button.ts"
import { Nothing } from "./Nothing.ts"

const title = words("title", "No workflow opened yet")
const says = words("words", "Drop a picture that ComfyUI made.")

export const NothingDemo = demo<Parameters<typeof Nothing>[1]>({
  name: "Nothing",
  says: "What a place says while it is empty: what would be there, and how it gets there. A list that a search emptied says so in a line instead.",
  code: code`Nothing(h, {
  title: ${title},
  words: ${says},
  action: Button(h, {
    onPress: Message.ClickedChoose()
  }).children("Choose a file")
})`,
  view: (h, { get, say }) =>
    Nothing(h, {
      title: get(title),
      words: get(says),
      action: Button(h, { onPress: say("ClickedChoose") }).children("Choose a file")
    }),
  isWide: true,
  props: {
    title: "What isn't there.",
    words: "How something gets there.",
    action: "What fills the place, or leads out of it."
  }
})
