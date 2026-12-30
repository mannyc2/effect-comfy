/** A button that puts text on the clipboard, and says whether the browser let it. */
import { Array, Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Button } from "./Button.ts"
import { Icon, type IconName } from "./Icon.ts"
import { iconButton } from "./IconButton.ts"
import { WriteText } from "./WriteText.ts"

const Rest = Command.make("Rest", { args: { seconds: Schema.Finite }, mode: "switch" }, ({ seconds }) =>
  Effect.sleep(`${seconds} seconds`)
)

const State = Schema.Literals(["Ready", "Copied", "Refused"])

const Message = UiSchema.TaggedEnum({ ClickedCopy: {}, Wrote: { isCopied: Schema.Boolean }, Rested: {} })

const icons: Readonly<Record<typeof State.Type, IconName>> = { Ready: "copy", Copied: "check", Refused: "alert" }
const said = { Copied: "Copied", Refused: "Your browser refused. Select it to copy it." } as const
/** Long enough to read what is said. */
const seconds = { Copied: 1.8, Refused: 4 } as const

export const CopyButton = Html.component({
  name: "CopyButton",
  props: Schema.Struct({
    text: Schema.String,
    /** What it copies, such as `Copy the code`. */
    name: Schema.String,
    /** An icon alone, one in the corner of what it copies, or a button with its name. */
    look: Schema.optional(Schema.Literals(["icon", "corner", "solid", "outline", "quiet"])),
    small: Schema.optional(Schema.Boolean)
  }),
  model: Schema.Struct({ state: State }),
  message: Message,
  // Nothing takes the word away again for someone who comes back.
  restore: false
}).make({
  init: () => ({ state: "Ready" as const }),
  update: {
    ClickedCopy: ($) =>
      $.run(WriteText.make({ text: $.props.text }).pipe(Command.map((isCopied) => Message.Wrote({ isCopied })))),
    Wrote: ($, { isCopied }) => {
      const state = isCopied ? "Copied" : "Refused"
      return $.set({ state }).run(Rest.make({ seconds: seconds[state] }).pipe(Command.map(() => Message.Rested())))
    },
    Rested: ($) => $.set({ state: "Ready" })
  },
  view: (h, { state }) => {
    const { look = "icon", name, small } = h.props
    const words = state === "Ready" ? name : said[state]
    const status = h.span
      .class("copy-said")
      .attr("role", "status")
      .children(state !== "Ready" && words)
    if (look === "icon" || look === "corner") {
      return h.span.class("copy", look === "corner" && "is-corner").children(
        iconButton(h, { name, small })
          .class(look === "corner" && "sample-copy")
          .attrs({ type: "button", "data-tip": words, "data-copy": state })
          .on("click", Message.ClickedCopy())
          .children(Icon(h, icons[state])),
        status
      )
    }
    return h.span.class("copy").children(
      Button(h, { look, small, onPress: Message.ClickedCopy() })
        .class("button-with-icon")
        .attrs({ "data-copy": state, "data-tip": state === "Refused" ? words : "" })
        // The longest of them holds its width, so that nothing beside it moves.
        .children(
          h.span.class("copy-words").children(
            Array.map(
              [
                ["Ready", name],
                ["Copied", "Copied"],
                ["Refused", "Refused"]
              ] as const,
              ([when, word]) =>
                h.span
                  .key(when)
                  .attr("aria-hidden", when === state ? undefined : "true")
                  .children(Icon(h, icons[when]), word)
            )
          )
        ),
      status
    )
  }
})
