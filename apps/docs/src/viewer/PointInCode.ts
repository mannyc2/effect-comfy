/**
 * Follows the pointer over the code of a workflow, and gives the node and the
 * input that it is at, or nothing. With it comes what was chosen at that time,
 * from the code's own `data-chosen`, since the page can hear of a press sooner.
 */
import { Effect, Queue, Stream } from "effect"
import { Mount } from "effect/ui"
import { left, moved, nowhere, type Pointing, pressed, shifted, type Told } from "./pointing.ts"
import type { Focus } from "./world.ts"

const focusAt = (target: EventTarget | Element | null): Focus | null => {
  const statement = target instanceof Element ? target.closest("[data-statement]") : null
  const node = statement?.getAttribute("data-statement") ?? null
  const input = target instanceof Element ? target.closest("[data-input]")?.getAttribute("data-input") : undefined
  return node === null ? null : { node, input: input ?? undefined }
}

export interface PointedAt {
  readonly focus: Focus | null
  readonly during: string
}

export const PointInCode = Mount.makeStream("PointInCode", {}, (code: HTMLElement) =>
  Stream.callback<PointedAt>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const quiet = new AbortController()
        const { signal } = quiet
        let state: Pointing = nowhere
        const take = ([next, tell]: Told): void => {
          state = next
          if (tell !== undefined) {
            Queue.offerUnsafe(queue, { focus: tell.focus, during: code.dataset["chosen"] ?? "" })
          }
        }
        const shift = (): void => {
          if (state.at !== null) {
            take(shifted(state, focusAt(document.elementFromPoint(state.at.x, state.at.y))))
          }
        }
        code.addEventListener(
          "pointermove",
          // A finger that goes over the code scrolls it.
          ({ clientX: x, clientY: y, pointerType, target }) =>
            pointerType === "touch" ? undefined : take(moved(state, { x, y }, focusAt(target))),
          { signal, passive: true }
        )
        code.addEventListener("pointerleave", () => take(left(state)), { signal })
        code.addEventListener("click", ({ clientX: x, clientY: y }) => (state = pressed({ x, y })), {
          signal,
          capture: true
        })
        document.addEventListener("scroll", () => shift(), { signal, passive: true, capture: true })
        // What opens below a line, such as the card of a value, makes the code longer.
        const resize = new ResizeObserver(() => shift())
        resize.observe(code)
        signal.addEventListener("abort", () => resize.disconnect())
        return quiet
      }),
      (quiet) => Effect.sync(() => quiet.abort())
    )
  )
)
