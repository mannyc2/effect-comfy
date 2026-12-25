import { Random } from "effect"
import { Command } from "effect/ui"

/** A seed that nobody chose, small enough for a number to hold it exactly. */
export const RollSeed = Command.make("RollSeed", {}, () => Random.nextIntBetween(0, 2 ** 48))
