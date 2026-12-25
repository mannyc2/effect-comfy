import { Effect, Schema } from "effect"
import { Command } from "effect/ui"

/** The browser refused to write to the clipboard, as it does on an address without https. */
export class NotCopied extends Schema.TaggedError<NotCopied, { readonly brand: unique symbol }>()("NotCopied", {
  cause: Schema.Defect()
}) {}

const write = (text: string) =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(text),
    catch: (cause) => new NotCopied({ cause })
  })

/** Puts text on the clipboard, and gives whether the browser let it. */
export const WriteText = Command.make("WriteText", { args: { text: Schema.String } }, ({ text }) =>
  write(text).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  )
)

/**
 * Puts text on the clipboard. It runs a moment longer, so that a button can say that it is done.
 * Where the browser refuses it ends at once.
 */
export const CopyText = Command.make("CopyText", { args: { text: Schema.String } }, ({ text }) =>
  write(text).pipe(Effect.andThen(Effect.sleep("1.4 seconds")), Effect.ignore)
)
