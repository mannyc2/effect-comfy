/**
 * The type the hand-written subcommands are exported at.
 */
import type { Command } from "effect/cli"

/**
 * A subcommand by its name, what it can fail with and what it needs. Its
 * flags are its own business: `comfy` only nests it, so from outside its
 * parsed input is `never`.
 */
export type Subcommand<Name extends string, E, R> = Command.Command<Name, never, unknown, E, R>
