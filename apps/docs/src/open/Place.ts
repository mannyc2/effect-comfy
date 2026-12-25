/** Where to open a workflow: an empty place for yours, and pictures that have one inside. */
import { Array, Option, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Cable } from "../ui/Cable.ts"
import { ChooseFile } from "./ChooseFile.ts"
import { addressOf, examples, OpenExample } from "./examples.ts"

const Message = UiSchema.TaggedEnum({
  Pointed: { file: Schema.String },
  Left: {},
  ClickedExample: { file: Schema.String },
  FailedExample: { reason: Schema.String }
})

export const Place = Html.component({
  name: "Place",
  model: Schema.Struct({
    /** The picture that someone points at, by its file. */
    pointed: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String)
  }),
  message: Message
}).make({
  init: () => ({ pointed: null, problem: null }),
  update: {
    Pointed: ($, { file }) => $.evolve({ pointed: file }),
    Left: ($) => $.evolve({ pointed: null }),
    ClickedExample: ($, { file }) =>
      $.evolve({ problem: null }).run(
        OpenExample.make({ file }).pipe(
          Command.match({
            onSuccess: () => Message.Left(),
            onFailure: ({ reason }) => Message.FailedExample({ reason })
          })
        )
      ),
    FailedExample: ($, { reason }) => $.evolve({ problem: reason })
  },
  view: (h, { pointed, problem }) => {
    const at = Array.findFirstIndex(examples, ({ file }) => file === pointed)
    return h.div.class("place").children(
      h.ul.class("place-examples").children(
        Array.map(examples, (example, index) =>
          h.li.key(example.file).children(
            h.button
              .class("place-example")
              .attrs({ type: "button", "aria-label": `Open the workflow of ${example.file}: ${example.shows}` })
              .on("click", Message.ClickedExample({ file: example.file }))
              .on("pointerenter", Message.Pointed({ file: example.file }))
              .on("pointerleave", Message.Left())
              .on("focus", Message.Pointed({ file: example.file }))
              .on("blur", Message.Left())
              .children(
                h.span.class("place-name").children(example.file),
                h.img.attrs({ src: addressOf(example), alt: "", width: "512", height: "512", decoding: "async" }),
                h.span.class("place-socket").attr("data-cable", `example-${index}`)
              )
          )
        )
      ),
      ChooseFile(h, {
        key: "yours",
        props: { class: `drop-node place-yours${Option.isSome(at) ? " is-taken" : ""}` },
        slots: {
          inside: [
            h.span.class("drop-title").children("Your workflow"),
            h.span.class("drop-body").children(h.span.class("drop-room").children("Drop a file, or choose one")),
            h.span.class("drop-socket").attr("data-socket", "")
          ]
        }
      }),
      problem === null
        ? h.p
            .key("hint")
            .class("place-hint")
            .children("No file at hand? Try one of these pictures. Each has its workflow inside.")
        : h.p.key("problem").class("place-hint is-problem").attr("role", "alert").children(problem),
      Cable(h, {
        from: Option.match(at, { onNone: () => ":not(*)", onSome: (index) => `[data-cable="example-${index}"]` }),
        to: Option.map(at, () => ".place-yours > .drop-socket"),
        wire: "IMAGE"
      })
    )
  }
})
