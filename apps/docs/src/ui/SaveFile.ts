import { Effect, Schema } from "effect"
import { Command, Component } from "effect/ui"
import { HtmlFiles } from "effect/ui/html"

/** Gives someone a file, which their browser puts with the others that they took. */
export const SaveFile = Command.make(
  "SaveFile",
  { args: { name: Schema.String, text: Schema.String, type: Schema.optional(Schema.String) } },
  ({ name, text, type = "application/json" }) =>
    Effect.as(HtmlFiles.download(new File([text], name, { type })), Component.noop)
)
