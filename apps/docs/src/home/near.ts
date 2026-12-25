/** What makes a figure live loads when someone is about to see it. Until then it is what the server wrote. */
import { Deferred, Effect, Schema, Array } from "effect"
import { Component, Mount } from "effect/ui"

const close = new Map<string, Deferred.Deferred<void>>()
const closeTo = (id: string): Deferred.Deferred<void> => {
  const known = close.get(id) ?? Deferred.makeUnsafe<void>()
  close.set(id, known)
  return known
}

/** Loads once the part with this id comes near to what is in view. The server, which writes all of it, loads at once. */
export const near =
  <A>(id: string, load: () => Promise<A>) =>
  (): Promise<A> =>
    import.meta.env.SSR ? load() : Effect.runPromise(Deferred.await(closeTo(id))).then(() => load())

/** Tells what waits for this part that it comes near. */
export const ComesNear = Mount.make("ComesNear", { args: { id: Schema.String } }, (element: Element, { id }) =>
  Effect.callback<void>((resume) => {
    const watch = new IntersectionObserver(
      (entries) => {
        if (Array.some(entries, ({ isIntersecting }) => isIntersecting)) {
          resume(Effect.void)
        }
      },
      { rootMargin: "75% 0%" }
    )
    watch.observe(element)
    return Effect.sync(() => watch.disconnect())
  }).pipe(Effect.andThen(Effect.sync(() => Deferred.doneUnsafe(closeTo(id), Effect.void))), Effect.as(Component.noop))
)
