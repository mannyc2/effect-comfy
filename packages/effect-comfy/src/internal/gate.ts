/**
 * Keyed gates: one call at a time does the work a key stands for, such as
 * queueing a prompt id, or copying an upload to a backend.
 */
import { Effect, HashMap, Latch, Option, Ref, type Scope } from "effect"

/**
 * Holds a call for `key` while another one has it, until the other lets go or
 * `settled` says its work is done. Gives the effect that lets the next call
 * through; closing the scope does too.
 */
export type Gate<K> = (
  key: K,
  settled?: Effect.Effect<boolean>
) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>

/** A gate of its own: the calls it holds are the ones that share it. */
export const makeGate = <K>(): Effect.Effect<Gate<K>> =>
  Effect.map(Ref.make(HashMap.empty<K, Latch.Latch>()), (pending) => {
    // The first call for a key leads; the others wait on its latch.
    const enter = (key: K) =>
      Ref.modify(
        pending,
        (
          map
        ): readonly [{ readonly leader: boolean; readonly latch: Latch.Latch }, HashMap.HashMap<K, Latch.Latch>] => {
          const existing = HashMap.get(map, key)
          if (Option.isSome(existing)) {
            return [{ leader: false, latch: existing.value }, map]
          }
          const latch = Latch.makeUnsafe(false)
          return [{ leader: true, latch }, HashMap.set(map, key, latch)]
        }
      )

    const leave = (key: K, latch: Latch.Latch): Effect.Effect<void> =>
      Effect.andThen(
        Ref.update(pending, (map) =>
          Option.exists(HashMap.get(map, key), (current) => current === latch) ? HashMap.remove(map, key) : map
        ),
        latch.open
      )

    // The latch of the key once this call has it; none when the work is settled.
    // Only the waits can be interrupted: `Effect.acquireRelease` would hold on
    // through an interrupt, and a key taken always gets its finalizer.
    const take = (key: K, settled: Effect.Effect<boolean>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          while (true) {
            if (yield* restore(settled)) {
              return Option.none<Latch.Latch>()
            }
            const { latch, leader } = yield* enter(key)
            if (leader) {
              yield* Effect.addFinalizer(() => leave(key, latch))
              return Option.some(latch)
            }
            yield* restore(latch.await)
          }
        })
      )

    return (key, settled = Effect.succeed(false)) =>
      Effect.map(take(key, settled), (taken) =>
        Option.match(taken, { onNone: () => Effect.void, onSome: (latch) => leave(key, latch) })
      )
  })
