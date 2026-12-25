/** Follows which part of a page is being read: the one that crosses a line two fifths down the window. */
import { Array, Effect, Option, Order, Queue, Stream } from "effect"
import { Mount } from "effect/ui"

const share = 0.4

/** The last part that begins above the line, or the first one. */
const partAt = (parts: ReadonlyArray<HTMLElement>): Option.Option<string> => {
  const line = innerHeight * share
  const sorted = Array.sort(
    Array.map(parts, (part) => ({ part, top: part.getBoundingClientRect().top })),
    Order.mapInput(Order.Number, ({ top }: { readonly top: number }) => top)
  )
  return Option.flatMapNullishOr(
    Option.orElse(
      Array.findLast(sorted, ({ top }) => top <= line),
      () => Array.head(sorted)
    ),
    ({ part }) => part.dataset["part"]
  )
}

/** Tells the name of the part, from `data-part`, each time that another one is read. */
export const FollowReading = Mount.makeStream("FollowReading", {}, (page: HTMLElement) =>
  Stream.callback<string>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const parts = Array.fromIterable(page.querySelectorAll<HTMLElement>("[data-part]"))
        const look = () => {
          Option.map(partAt(parts), (part) => Queue.offerUnsafe(queue, part))
        }
        // The answer changes when a part begins above the line, or no longer does. So it looks at all that is
        // above: of the line alone it would hear nothing when someone jumps from between two parts to between two others.
        const observer = new IntersectionObserver(look, {
          rootMargin: `1000000px 0px -${(1 - share) * 100}% 0px`
        })
        for (const part of parts) {
          observer.observe(part)
        }
        look()
        return observer
      }),
      (observer) => Effect.sync(() => observer.disconnect())
    )
  ).pipe(Stream.changes)
)
