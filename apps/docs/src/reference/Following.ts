/** Follows which part of a long page is at the top of the window, and keeps its name in sight in the list beside it. */
import { Array, Effect, Option, Queue, Stream } from "effect"
import { Mount } from "effect/ui"

/** How far down the window something has to begin to be the one that is read, in pixels. A link leaves it above that. */
const line = 130

const partAt = (parts: ReadonlyArray<HTMLElement>): Option.Option<string> =>
  Option.flatMapNullishOr(
    Array.findLast(parts, (part) => part.getBoundingClientRect().top <= line),
    (part) => part.dataset["part"]
  )

/** The parts have `data-part`, and what lists them has `data-lists` with the same name. */
export const FollowParts = Mount.makeStream("FollowParts", {}, (page: HTMLElement) =>
  Stream.callback<string>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const parts = Array.fromIterable(page.querySelectorAll<HTMLElement>("[data-part]"))
        const controller = new AbortController()
        let frame = 0
        const look = () => {
          frame = 0
          const part = Option.getOrElse(partAt(parts), () => "")
          Queue.offerUnsafe(queue, part)
        }
        const later = () => {
          frame = frame === 0 ? requestAnimationFrame(() => look()) : frame
        }
        addEventListener("scroll", () => later(), { passive: true, signal: controller.signal })
        look()
        return () => {
          controller.abort()
          cancelAnimationFrame(frame)
        }
      }),
      (stop) => Effect.sync(stop)
    )
  ).pipe(
    Stream.changes,
    Stream.tap((part) =>
      Effect.sync(() => {
        const listed = Array.fromIterable(page.querySelectorAll<HTMLElement>("[data-lists]"))
        const link = Array.findFirst(listed, (each) => each.dataset["lists"] === part && each.offsetParent !== null)
        const list = Option.flatMapNullishOr(link, (each) => each.closest<HTMLElement>("[data-scrolls]"))
        Option.map(Option.all({ link, list }), ({ link: current, list: box }) => {
          const { bottom, top } = current.getBoundingClientRect()
          const around = box.getBoundingClientRect()
          // Only the list moves, never the page.
          if (top < around.top + 40 || bottom > around.bottom - 40) {
            box.scrollBy({ top: top - around.top - around.height / 2 })
          }
        })
      })
    )
  )
)
