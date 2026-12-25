import { Schema } from "effect"
import { Head } from "effect/ui"
import { Html } from "effect/ui/html"

export const Tools = Html.component({
  name: "Tools",

  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  head: () => [Head.title("Tools")],
  view: (h) => h.div.class("page").children(h.h1("Tools"))
})
