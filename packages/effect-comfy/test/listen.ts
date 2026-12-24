import { Effect, MutableRef, Option, Record } from "effect"
import type { Reactivity } from "effect/reactivity"

/**
 * Listens to each of `keys` until the scope closes. `woken` gives how often
 * each was invalidated since it last ran, leaving out those that were not.
 */
export const listen = Effect.fnUntraced(function* (reactivity: Reactivity.Reactivity, keys: ReadonlyArray<string>) {
  const counts = MutableRef.make<Readonly<Record<string, number>>>({})
  yield* Effect.forEach(
    keys,
    (key) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          reactivity.registerUnsafe([key], () => {
            MutableRef.update(counts, (all) =>
              Record.set(all, key, Option.getOrElse(Record.get(all, key), () => 0) + 1)
            )
          })
        ),
        (unregister) => Effect.sync(unregister)
      ),
    { discard: true }
  )
  return { woken: Effect.sync(() => MutableRef.getAndSet(counts, {})) }
})
