import type { Component } from "effect/ui"
import { code, demo } from "../design/demo.ts"
import { words } from "../design/knobs.ts"
import { FileList } from "./FileList.ts"
import { Peek } from "./Peek.ts"

const label = words("words", "2 model files")
const title = words("title", "Where the files go")

export const PeekDemo = demo<Component.Props<typeof Peek>>({
  name: "Peek",
  says: "A word in a sentence that opens what is behind it: a list of files, a note. The sentence says enough without it.",
  code: code`Peek(h, {
  key: "files",
  props: {
    words: ${label},
    title: ${title}
  },
  slots: { body: FileList(h, files) }
})`,
  view: (h, { get, key }) =>
    h.div(
      "It needs ",
      Peek(h, {
        key,
        props: { words: get(label), title: get(title) },
        slots: {
          body: FileList(h, [
            { name: "z_image_turbo_bf16.safetensors", folder: "models/diffusion_models", note: "12 GB" },
            { name: "ae.safetensors", folder: "models/vae", note: "335 MB" }
          ])
        }
      }),
      "."
    ),
  states: [
    { name: "Hover", under: "hover", at: ".choice-trigger" },
    { name: "Focus", under: "focus", at: ".choice-trigger" }
  ],
  room: 16,
  props: {
    words: "The words that open it.",
    title: "What is in it, as its heading."
  },
  keys: [
    [["Enter"], "opens it, and goes into it"],
    [["Esc"], "closes it, and goes back to the word"]
  ]
})
