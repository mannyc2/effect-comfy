/**
 * Drags a number to a side to change it, in the code as on a node, the way
 * ComfyUI's own number fields do. A number says which input it is of in its
 * `data-number`, and anything without one is left alone.
 */
import { Effect, Option, Queue, Schema, Stream, String } from "effect"
import { Mount } from "effect/ui"
import { Key } from "../data/Doc.ts"
import { withoutClick } from "./dragged.ts"

/** How many steps up or down a drag asks for, since it last did. */
export const Steps = Schema.Struct({ of: Key, by: Schema.Int, isFirst: Schema.Boolean })
export type Steps = typeof Steps.Type

/** What to put in `data-number`. */
export const numberName = ({ key, node }: Key): string => `${node}/${key}`

const keyIn = (name: string): Key => {
  const cut = Option.getOrElse(String.indexOf(name, "/"), () => name.length)
  return { node: String.slice(name, 0, cut), key: String.slice(name, cut + 1) }
}

// So far a press may still be a click.
const slack = 4
const pixelsPerStep = 7

const start = (scope: HTMLElement, report: (steps: Steps) => void) => {
  const quiet = new AbortController()
  const { signal } = quiet
  const endDrag = withoutClick(signal)
  let held: { readonly target: HTMLElement; readonly pointer: number; readonly name: string; x: number } | undefined
  let isDragging = false

  scope.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-number]") : undefined
      const name = target?.dataset["number"]
      // A finger scrolls the page with the same movement.
      if (event.button === 0 && event.pointerType !== "touch" && target !== null && target !== undefined && name) {
        held = { target, pointer: event.pointerId, name, x: event.clientX }
        isDragging = false
      }
    },
    { signal }
  )
  const release = (): void => {
    if (isDragging) {
      endDrag()
    }
    held = undefined
    isDragging = false
    delete scope.dataset["scrubbing"]
  }
  scope.addEventListener(
    "pointermove",
    (event) => {
      if (held === undefined || event.pointerId !== held.pointer) {
        return
      }
      // It was let go where this element doesn't hear of it.
      if (event.buttons === 0) {
        release()
        return
      }
      const moved = event.clientX - held.x
      if (!isDragging && Math.abs(moved) < slack) {
        return
      }
      const isFirst = !isDragging
      if (isFirst) {
        isDragging = true
        held.target.setPointerCapture(held.pointer)
        scope.dataset["scrubbing"] = ""
      }
      const by = Math.trunc(moved / pixelsPerStep)
      if (by !== 0 || isFirst) {
        held.x += by * pixelsPerStep
        report({ of: keyIn(held.name), by, isFirst })
      }
      // Else it would select the text it goes over.
      event.preventDefault()
    },
    { signal }
  )
  scope.addEventListener("pointerup", () => release(), { signal })
  scope.addEventListener("pointercancel", () => release(), { signal })
  return { close: () => quiet.abort() }
}

/** Reports drags of the numbers in an element. */
export const ScrubNumbers = Mount.makeStream("ScrubNumbers", {}, (scope: HTMLElement) =>
  Stream.callback<Steps>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => start(scope, (steps) => Queue.offerUnsafe(queue, steps))),
      (each) => Effect.sync(() => each.close())
    )
  )
)
