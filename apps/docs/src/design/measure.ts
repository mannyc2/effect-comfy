/** How large what is in an element is, and where in it, now and whenever that changes. */
import { Array, Effect, Queue, Stream } from "effect"
import { Mount } from "effect/ui"
import type { Box } from "../data/Doc.ts"

/** What has no box of its own has those of what is in it. */
const rectsOf = (element: Element): ReadonlyArray<DOMRect> =>
  Array.flatMap(Array.fromIterable(element.children), (child) =>
    getComputedStyle(child).display === "contents" ? rectsOf(child) : [child.getBoundingClientRect()]
  )

/** A word in a sentence is as large as the sentence makes it, which says nothing. */
const isSentence = (stage: HTMLElement): boolean => stage.firstElementChild?.localName === "p"

const boxOf = (stage: HTMLElement): Box => {
  const origin = stage.getBoundingClientRect()
  const rects = isSentence(stage) ? [] : Array.filter(rectsOf(stage), ({ height, width }) => width > 1 && height > 1)
  const left = Math.min(...Array.map(rects, (rect) => rect.left))
  const top = Math.min(...Array.map(rects, (rect) => rect.top))
  const right = Math.max(...Array.map(rects, (rect) => rect.right))
  const bottom = Math.max(...Array.map(rects, (rect) => rect.bottom))
  return rects.length === 0
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { x: left - origin.left, y: top - origin.top, width: right - left, height: bottom - top }
}

export const MeasureContent = Mount.makeStream("MeasureContent", {}, (stage: HTMLElement) =>
  Stream.callback<Box>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        let frame = 0
        const measure = (): void => {
          cancelAnimationFrame(frame)
          frame = requestAnimationFrame(() => void Queue.offerUnsafe(queue, boxOf(stage)))
        }
        const sizes = new ResizeObserver(() => measure())
        sizes.observe(stage)
        const changes = new MutationObserver(() => {
          for (const child of stage.children) {
            sizes.observe(child)
          }
          measure()
        })
        changes.observe(stage, { subtree: true, childList: true, characterData: true, attributes: true })
        for (const child of stage.children) {
          sizes.observe(child)
        }
        return () => {
          cancelAnimationFrame(frame)
          sizes.disconnect()
          changes.disconnect()
        }
      }),
      (stop) => Effect.sync(() => stop())
    )
  ).pipe(Stream.changes)
)
