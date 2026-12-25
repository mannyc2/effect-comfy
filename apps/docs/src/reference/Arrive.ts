/** Tells a page that it is in a browser, once it is. The build runs no commands. */
import { Effect } from "effect"
import { Command } from "effect/ui"

export const Arrive = Command.make("Arrive", {}, () => Effect.void)
