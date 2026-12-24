import { Effect, Formatter, Predicate, Schema } from "effect"
import { StoreError } from "../EvalError.ts"

const isStoreError = Schema.is(StoreError)

/**
 * A failure as a report says it. The store's own says nothing of an arm, so it
 * stays a failure, and ends the eval.
 */
export const failureText = (error: unknown): Effect.Effect<string, StoreError> =>
  isStoreError(error)
    ? Effect.fail(error)
    : Effect.succeed(Predicate.isError(error) ? `${error.name}: ${error.message}` : Formatter.format(error))
