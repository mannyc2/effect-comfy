import type { Component } from "effect/ui"
import { code, demo } from "../design/demo.ts"
import { oneOf, to, words, yesNo } from "../design/knobs.ts"
import { CopyButton } from "./CopyButton.ts"

const look = oneOf("look", ["outline", "quiet", "solid", "icon"])
const small = yesNo("small")
const name = words("name", "Copy the command")
const text = words("text", "bun add effect-comfy")

export const CopyButtonDemo = demo<Component.Props<typeof CopyButton>>({
  name: "CopyButton",
  says: "Puts text on the clipboard, and says whether that worked: a browser refuses it on an address without https. Its width stays the same when its words change.",
  code: code`CopyButton(h, {
  key: "copy",
  props: {
    look: ${look},
    small: ${small},
    name: ${name},
    text: ${text}
  }
})`,
  view: (h, { get, key }) =>
    CopyButton(h, { key, props: { look: get(look), small: get(small), name: get(name), text: get(text) } }),
  states: [
    { name: "Hover", settings: to(name, "Copy"), under: "hover", at: "button" },
    { name: "Focus", settings: to(name, "Copy"), under: "focus", at: "button" },
    { name: "Icon", settings: to(look, "icon") },
    { name: "Quiet and small", settings: { ...to(look, "quiet"), ...to(small, true), ...to(name, "Copy") } }
  ],
  props: {
    text: "What goes on the clipboard.",
    name: "What it copies. An `icon` shows it as a tip.",
    look: "The looks of a `Button`, an `icon` alone, or an icon in the `corner` of what it copies.",
    small: "For a bar, or beside something it is about."
  }
})
