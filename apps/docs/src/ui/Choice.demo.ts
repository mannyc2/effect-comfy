import type { Component } from "effect/ui"
import { code, demo } from "../design/demo.ts"
import { oneOf, to, words, yesNo } from "../design/knobs.ts"
import { Choice } from "./Choice.ts"

const look = oneOf("look", ["word", "field", "button", "code"])
const value = oneOf("value", ["rtx-4070", "rtx-4090", "a100", "m3-max"])
const disabled = yesNo("disabled")
const icon = oneOf("icon", ["none", "chip", "layout"], { areNames: true })
const title = words("title", "Graphics card")
const signOf = (name: "none" | "chip" | "layout") => (name === "none" ? {} : { icon: name })
const options = [
  { value: "rtx-4070", label: "RTX 4070", note: "12 GB" },
  { value: "rtx-4090", label: "RTX 4090", note: "24 GB" },
  { value: "a100", label: "A100", note: "80 GB" },
  { value: "m3-max", label: "M3 Max", note: "64 GB" }
]

export const ChoiceDemo = demo<Component.Props<typeof Choice>>({
  name: "Choice",
  says: "One of a few that are only of interest when someone wants another: up to a dozen. It can be a `word` in a sentence, so that the sentence says what is chosen. More than a dozen are a `Pick`, which can be searched.",
  code: code`Choice(h, {
  key: "gpu",
  props: {
    name: "Your GPU",
    look: ${look},
    value: ${value},
    title: ${title},
    options: gpus
  },
  onEmit: {
    Picked: ({ value }) => Message.PickedGpu({ value })
  }
})`,
  view: (h, { get, key, take }) => {
    const choice = Choice(h, {
      key,
      props: {
        name: "Your GPU",
        look: get(look),
        value: get(value),
        disabled: get(disabled),
        ...(get(title) !== "" && { title: get(title) }),
        ...signOf(get(icon)),
        options
      },
      onEmit: { Picked: ({ value: picked }) => take(value, "PickedGpu")(picked) }
    })
    return get(look) === "word" ? h.div("On an ", choice, " it takes 12 seconds.") : choice
  },
  states: [
    { name: "Hover", under: "hover", at: ".choice-trigger" },
    { name: "Focus", under: "focus", at: ".choice-trigger" },
    { name: "Field", settings: to(look, "field") },
    { name: "Button", settings: to(look, "button") },
    { name: "Button in a bar", settings: { ...to(look, "button"), ...to(icon, "chip") } },
    { name: "Code", settings: to(look, "code") },
    { name: "Disabled", settings: { ...to(look, "field"), ...to(disabled, true) } }
  ],
  room: 20,
  props: {
    name: "What is chosen, for those who hear the page.",
    value: "The one that is chosen.",
    shown: "How the chosen one is written, where that isn't its label. A sentence may need an article.",
    title: "Above the options, where the place alone doesn't say what they are.",
    icon: "Before the chosen one, for a bar where nothing beside it says what it is. Its name is then shown beside the pointer.",
    options:
      "Each with its value and its label, and with a note where something tells it from the others. One of another kind is `isApart`, under a line. A `layout` has a picture of it.",
    look: "Where it is: a `word` in a sentence, `code`, a `button` in a bar, or the `field` of a form.",
    disabled: "It can't be changed now."
  },
  keys: [
    [["\u{2193}"], "opens it, and goes to the next one"],
    [["A"], "goes to the next one that begins with that letter"],
    [["Enter"], "picks the one with the focus"],
    [["Esc"], "closes it and changes nothing"]
  ]
})
