import { code, demo } from "../design/demo.ts"
import { to, words, yesNo } from "../design/knobs.ts"
import { Busy } from "./Busy.ts"
import { Button } from "./Button.ts"

const label = words("words", "Reading the file")
const isButton = yesNo("isButton")

export const BusyDemo = demo<Parameters<typeof Busy>[1]>({
  name: "Busy",
  says: "Something is on its way, for as long as nobody knows how long. The words say what it is, and are read aloud. What takes less than a second needs none, and where the share that is done is known, show the share.",
  code: code`Busy(h, { words: ${label} })`,
  view: (h, { get, say }) =>
    get(isButton)
      ? Button(h, { look: "outline", busy: true, onPress: say("Clicked") }).children("Read it")
      : Busy(h, { words: get(label) }),
  states: [
    { name: "On the canvas", isOnCanvas: true },
    { name: "A button has it in itself", settings: to(isButton, true) }
  ],
  room: 13,
  props: {
    words:
      "What goes on. Leave it `undefined` until something does, and keep the part in the page, so that the words are read aloud when they come."
  }
})
