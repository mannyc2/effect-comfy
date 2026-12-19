/**
 * The pool's at-most-once gate: one call at a time queues a given prompt id.
 */
import { Effect, HashMap, Latch, Option, Ref, type Scope } from "effect"
import type { PromptId } from "../../ComfySchema.ts"

/** Holds a call that queues `promptId` while another one does; see `ComfyBackends.queueGate`. */
export type QueueGate = (
  promptId: PromptId,
  settled: Effect.Effect<boolean>
) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>

/** A gate of its own: the calls it holds are the ones that share it. */
export const makeQueueGate: Effect.Effect<QueueGate> = Effect.map(
  Ref.make(HashMap.empty<PromptId, Latch.Latch>()),
  (pending) => {
    // The first call for a prompt id leads; the others wait on its latch.
    const enter = (promptId: PromptId) =>
      Ref.modify(
        pending,
        (
          map
        ): readonly [
          { readonly leader: boolean; readonly latch: Latch.Latch },
          HashMap.HashMap<PromptId, Latch.Latch>
        ] => {
          const existing = HashMap.get(map, promptId)
          if (Option.isSome(existing)) {
            return [{ leader: false, latch: existing.value }, map]
          }
          const latch = Latch.makeUnsafe(false)
          return [{ leader: true, latch }, HashMap.set(map, promptId, latch)]
        }
      )

    const leave = (promptId: PromptId, latch: Latch.Latch): Effect.Effect<void> =>
      Effect.andThen(
        Ref.update(pending, (map) =>
          Option.exists(HashMap.get(map, promptId), (current) => current === latch)
            ? HashMap.remove(map, promptId)
            : map
        ),
        latch.open
      )

    return (promptId, settled) => {
      const release = (gate: Option.Option<Latch.Latch>): Effect.Effect<void> =>
        Option.match(gate, {
          onNone: () => Effect.void,
          onSome: (latch) => leave(promptId, latch)
        })
      return Effect.map(
        Effect.acquireRelease(
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              while (true) {
                if (yield* restore(settled)) {
                  return Option.none<Latch.Latch>()
                }
                const gate = yield* enter(promptId)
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
  }
)
