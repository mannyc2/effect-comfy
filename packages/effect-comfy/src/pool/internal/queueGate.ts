/**
 * The pool's keyed gates: one call at a time queues a given prompt id, and
 * one copies a given upload to a given backend.
 */
import { Effect, HashMap, Latch, Option, Ref, type Scope } from "effect"
import type { PromptId } from "../../ComfySchema.ts"

/**
 * Holds a call for `key` while another one holds it, until `settled` says the
 * work is done or the other call lets go. Gives the effect that lets the next
 * call through; closing the scope does too.
 */
export type Gate<K> = (
  key: K,
  settled: Effect.Effect<boolean>
) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>

/** Holds a call that queues `promptId` while another one does; see `BackendInternals.queueGate`. */
export type QueueGate = Gate<PromptId>

/** Holds a call that copies an upload to a backend while another one does; see `BackendInternals.copyGate`. */
export type CopyGate = Gate<string>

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

    return (key, settled) => {
      const release = (gate: Option.Option<Latch.Latch>): Effect.Effect<void> =>
        Option.match(gate, {
          onNone: () => Effect.void,
          onSome: (latch) => leave(key, latch)
        })
      return Effect.map(
        Effect.acquireRelease(
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              while (true) {
                if (yield* restore(settled)) {
                  return Option.none<Latch.Latch>()
                }
                const gate = yield* enter(key)
                if (gate.leader) {
                  return Option.some(gate.latch)
                }
                yield* restore(gate.latch.await)
              }
            })
          ),
          (gate) => release(gate)
        ),
        (gate) => release(gate)
      )
    }
  })
