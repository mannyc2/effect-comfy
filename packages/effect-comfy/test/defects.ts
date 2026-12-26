import { Effect, Exit, Result } from "effect"

/** What `effect` dies of, or `undefined` when it does not. */
export const defectOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.exit(effect), (exit) => Result.getOrUndefined(Exit.findDefect(exit)))
