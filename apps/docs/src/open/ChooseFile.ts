/** A button that asks for a file, and opens the workflow in it. */
import { Array, Option, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html, HtmlFiles } from "effect/ui/html"
import { accepted } from "./files.ts"
import { OpenFile } from "./Inbox.ts"

const Message = UiSchema.TaggedEnum({
  Clicked: {},
  Picked: { files: Schema.Array(Schema.instanceOf(File)) }
})

export const ChooseFile = Html.component({
  name: "ChooseFile",
  props: Schema.Struct({
    /** What the button looks like. */
    class: Schema.String
  }),
  slots: ["inside"],
  model: Schema.Null,
  message: Message
}).make({
  init: () => null,
  update: {
    Clicked: ($) => $.run(HtmlFiles.pick(({ files }) => Message.Picked({ files }), { accept: accepted })),
    Picked: ($, { files }) =>
      Option.match(Array.head(files), {
        onNone: () => $.model,
        onSome: (file) => $.run(OpenFile.make({ file }).pipe(Command.asNoop))
      })
  },
  view: (h) =>
    h.button.class(h.props.class).attr("type", "button").on("click", Message.Clicked()).children(h.slots.inside)
})
