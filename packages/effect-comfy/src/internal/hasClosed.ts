import { Effect, MutableRef, type Scope } from "effect"

/**
 * Gives a test of whether the scope closed what was made here. Until then the
 * finalizers that were added later run, and they may still use it, while
 * `Scope.state` says `Closed` before any of them.
 */
export const hasClosed: Effect.Effect<() => boolean, never, Scope.Scope> = Effect.suspend(() => {
  const closed = MutableRef.make(false)
  return Effect.as(
    Effect.addFinalizer(() => Effect.sync(() => MutableRef.set(closed, true))),
    () => MutableRef.get(closed)
  )
})
