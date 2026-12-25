import { code, demo } from "../design/demo.ts"
import { oneOf, to, words, yesNo } from "../design/knobs.ts"
import { Button } from "./Button.ts"
import { Notice } from "./Notice.ts"

const weight = oneOf("weight", ["wrong", "doubt", "note"])
const title = words("title", "The picture is too large for your GPU")
const says = words("words", "It needs 14 GB, and an RTX 4070 has 12.")
const look = oneOf("look", ["box", "plain"])
const hasAction = yesNo("actions", true)

export const NoticeDemo = demo<Parameters<typeof Notice>[1]>({
  name: "Notice",
  says: "Something to know before going on. It says what is so, what comes of it, and what to do, in this order. It never says that someone made a mistake.",
  code: code`Notice(h, {
  weight: ${weight},
  look: ${look},
  title: ${title},
  words: ${says},
  actions: [
    Button(h, {
      look: "outline",
      small: true,
      onPress: Message.ClickedSmaller()
    }).children("Make it 1024 wide")
  ]
})`,
  view: (h, { get, say }) =>
    Notice(h, {
      weight: get(weight),
      look: get(look),
      title: get(title),
      words: get(says),
      actions: get(hasAction)
        ? [
            Button(h, { look: "outline", small: true, onPress: say("ClickedSmaller") })
              .key("smaller")
              .children("Make it 1024 wide")
          ]
        : []
    }),
  states: [
    {
      name: "Doubt",
      settings: {
        ...to(weight, "doubt"),
        ...to(title, "50 steps are more than this model needs"),
        ...to(says, "It was made for 8, and more change little."),
        ...to(hasAction, false)
      }
    },
    {
      name: "Note",
      settings: {
        ...to(weight, "note"),
        ...to(title, "The first run takes longer"),
        ...to(says, "ComfyUI reads 6.9 GB from the disk before it starts."),
        ...to(hasAction, false)
      }
    }
  ],
  isWide: true,
  props: {
    weight: "`wrong` stops what someone wants to do, `doubt` may, and a `note` is good to know.",
    title: "What is so, in a few words. It can be a button, where the notice is about something in sight.",
    words: "Why, and what comes of it.",
    actions: "A button, or a few, that answer it.",
    look: "In a `box`, or `plain` where it is one of a list or already in a box."
  }
})
