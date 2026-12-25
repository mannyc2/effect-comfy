import { code, demo } from "../design/demo.ts"
import { words, yesNo } from "../design/knobs.ts"
import { Button } from "./Button.ts"
import { Sheet } from "./Sheet.ts"

const open = yesNo("open")
const small = yesNo("small", true)
const title = words("title", "Take the poster along")

export const SheetDemo = demo<Parameters<typeof Sheet>[1]>({
  name: "Sheet",
  says: "Something to do with what the page is about, that needs all the attention for a moment. The page waits under it. On a phone it comes up from below. What is only to be read is better in the page.",
  code: code`Sheet(h, {
  key: "take",
  open: ${open},
  title: ${title},
  small: ${small},
  button: { words: "Take it along", look: "outline" },
  onOpen: Message.OpenedTake(),
  onClose: Message.ClosedTake(),
  body: () => h.div.class("sheet-body").children(…)
})`,
  view: (h, { get, key, take }) => {
    const set = take(open, "Took")
    return Sheet(h, {
      key,
      open: get(open),
      title: get(title),
      small: get(small),
      button: { words: "Take it along", look: "outline" },
      onOpen: set(true),
      onClose: set(false),
      body: () =>
        h.div
          .class("sheet-body")
          .children(
            h.p("The picture has its workflow inside. Drop it on ComfyUI, and it opens there."),
            Button(h, { onPress: set(false) }).children("Save the picture")
          )
    })
  },
  props: {
    key: "Tells it from others in the same view.",
    open: "Whether it is open.",
    title: "What it is for. It is read aloud when the sheet opens.",
    button:
      "The button that opens it: its words, its icon and its look. Leave it out if something else opens the sheet, such as a choice in a list. The focus goes back there.",
    small: "As wide as a question with its answers, and as high as what is on it.",
    onOpen: "The message of the button.",
    onClose: "The message of the cross, of Escape, and of a press beside the sheet.",
    body: "What is on it. It is asked for only while the sheet is open. The class `sheet-body` gives words, fields and buttons their distance from the edge."
  },
  keys: [
    [["Esc"], "closes it, and goes back to its button"],
    [["Tab"], "goes round within it"]
  ]
})
