/** Code to take along, with a button that copies it. */
import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { Code } from "../data/Doc.ts"
import { CodeBlock } from "./Code.ts"
import { CopyButton } from "./CopyButton.ts"

export const Sample = Html.component({
  name: "Sample",
  props: Schema.Struct({
    code: Code,
    /** The file it goes in. */
    file: Schema.optional(Schema.String)
  }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const { code, file } = h.props
    return h.figure
      .class("sample")
      .children(
        file !== undefined && h.figcaption.class("sample-file").children(file),
        CodeBlock(h, code),
        CopyButton(h, { key: "copy", props: { text: code.source, name: "Copy the code", look: "corner" } })
      )
  }
})
