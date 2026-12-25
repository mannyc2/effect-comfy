import { Schema } from "effect"
import { Head } from "effect/ui"
import { Html } from "effect/ui/html"
import { CompareRoute } from "../../routes.ts"

export const Compare = Html.component({
  name: "Compare",
  props: Schema.Struct({ route: CompareRoute }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  head: () => [Head.title("Compare")],
  view: (h) => h.div.class("page").children(h.h1("Compare"))
})
