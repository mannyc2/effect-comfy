/** What the fields of the kit share. They check what comes with an event, since `h.el` knows nothing of it. */
import { Schema } from "effect"
import { HtmlKeyboard } from "effect/ui/html"

const isTyped = Schema.is(Schema.Struct({ value: Schema.String }))
const Offset = Schema.NullOr(Schema.Int)
const isPressed = Schema.is(
  Schema.Struct({
    key: Schema.String,
    code: Schema.String,
    shift: Schema.Boolean,
    ctrl: Schema.Boolean,
    alt: Schema.Boolean,
    meta: Schema.Boolean,
    composing: Schema.Boolean,
    repeat: Schema.Boolean,
    editable: Schema.Boolean,
    selectionStart: Offset,
    selectionEnd: Offset
  })
)

/** Gives a message for the text that a field holds after a change. */
export const onText =
  <M>(message: (text: string) => M) =>
  (event: unknown) =>
    isTyped(event) ? message(event.value) : undefined

/** Gives a message for one key, with no other held, while someone types. With `preventDefault`, the key does nothing else then. */
export const onKey = <M>(key: string, message: M) => {
  const handle = HtmlKeyboard.shortcuts([{ key, message, shift: false, whileTyping: true }])
  return (event: unknown) => (isPressed(event) ? handle(event) : undefined)
}
