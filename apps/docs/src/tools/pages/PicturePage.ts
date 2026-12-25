import { Schema } from "effect"
import { Head } from "effect/ui"
import { Html } from "effect/ui/html"
import { PictureRoute } from "../../routes.ts"

export const Picture = Html.component({
  name: "Picture",
  props: Schema.Struct({ route: PictureRoute }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  head: () => [Head.title("Picture")],
  view: (h) => h.div.class("page").children(h.h1("Picture"))
})
