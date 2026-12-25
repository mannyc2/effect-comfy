import { Effect, Schema } from "effect"
import { Command } from "effect/ui"

/** The browser refused to write to the clipboard, as it does on an address without https. */
export class NotCopied extends Schema.TaggedError<NotCopied, { readonly brand: unique symbol }>()("NotCopied", {
  cause: Schema.Defect()
}) {}

/** Puts text on the clipboard, and gives whether the browser let it. */
export const WriteText = Command.make("WriteText", { args: { text: Schema.String } }, ({ text }) =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(text),
    catch: (cause) => new NotCopied({ cause })
  }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  )
)
