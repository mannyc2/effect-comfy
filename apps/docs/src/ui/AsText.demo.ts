import type { Component } from "effect/ui"
import { code, demo } from "../design/demo.ts"
import { AsText } from "./AsText.ts"

export const AsTextDemo = demo<Component.Props<typeof AsText>>({
  name: "AsText",
  says: "A page as Markdown: a button that opens what can be done with it, which is to copy it for an agent, or to read it.",
  code: code`AsText(h, { key: "as-text", props: { href: "/guides/get-started" } })`,
  view: (h, { key }) => AsText(h, { key, props: { href: "/guides/get-started" } }),
  props: { href: "The address of the page. Its Markdown is there too, with `.md` after it." }
})
