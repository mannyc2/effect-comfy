/** The `PoolHooks` attached to a pool, and how it calls them. */
import { Cause, Effect, Exit, Ref } from "effect"
import type { PoolHooks } from "../PoolHooks.ts"

/** Hooks as they are attached: in an object of its own, which detaches them. */
export interface Attached {
  readonly hooks: PoolHooks
}

/** The hooks of a pool, in the order they were attached. */
export type AttachedHooks = Ref.Ref<ReadonlyArray<Attached>>

/** Who hears of a call: read once, when it is decided where the call goes. */
export type Listeners = Effect.Effect<ReadonlyArray<Attached>>

/** No hooks yet. */
export const makeAttached: Effect.Effect<AttachedHooks> = Ref.make<ReadonlyArray<Attached>>([])

/**
 * Calls one hook of each of `told`. What fails or dies is logged and ignored,
 * so an observer never breaks the caller. One that interrupts itself interrupts
 * it, once all of them were told.
 */
export const runHook = (
  told: ReadonlyArray<Attached>,
  invoke: (hooks: PoolHooks) => Effect.Effect<void> | undefined
): Effect.Effect<void> =>
  Effect.flatMap(
    Effect.forEach(told, ({ hooks }) =>
      Effect.suspend(() => invoke(hooks) ?? Effect.void).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logWarning("PoolHooks callback failed", cause)
        ),
        Effect.exit
      )
    ),
    (exits) => Exit.asVoidAll(exits)
  )
