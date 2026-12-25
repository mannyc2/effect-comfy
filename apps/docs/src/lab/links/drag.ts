/**
 * Drags the wires of a board. One starts at an output, or at an input, which
 * lets go of the wire it has, as in ComfyUI's editor. The board names its
 * sockets in `data-source` and `data-target`, and has a path for the wire that
 * is held.
 */
import { Effect, Queue, Schema, Stream } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Source, Target } from "./Wiring.ts"

/** A wire that is held: the output it is of, the input it was taken from, and the one it is over. */
export const Aim = Schema.Struct({
  source: Source,
  from: Schema.optional(Target),
  target: Schema.optional(Target)
})
export type Aim = typeof Aim.Type

export const Dragged = UiSchema.TaggedEnum({
  Aimed: { aim: Aim },
  /** Let go: it stays where it was last aimed at. */
  Dropped: {},
  Cancelled: {}
})
export type Dragged = typeof Dragged.Type

const isSource = Schema.is(Source)
const isTarget = Schema.is(Target)

/** From here on, a wire goes to a socket on its own. */
const snaps = 40
// So far a press may still be a click.
const slack = 3

interface Spot {
  readonly x: number
  readonly y: number
}

/** The points that bend a wire as the editor does: it leaves its output, and comes to its input, from the side. */
export const bend = (from: Spot, to: Spot): readonly [out: Spot, into: Spot] => {
  const pull = Math.hypot(to.x - from.x, to.y - from.y) / 4
  return [
    { x: from.x + pull, y: from.y },
    { x: to.x - pull, y: to.y }
  ]
}

interface Held {
  readonly pointer: number
  readonly source: Source
  readonly from: Target | undefined
  readonly start: Spot
  readonly pressed: Spot
  /** What was last told of it. */
  aimedAt: Target | "nothing" | undefined
}

const start = (board: HTMLElement, report: (dragged: Dragged) => void) => {
  const quiet = new AbortController()
  const { signal } = quiet
  const wire = board.querySelector("[data-loose]")
  let held: Held | undefined

  const spotAt = ({ clientX, clientY }: { readonly clientX: number; readonly clientY: number }): Spot => {
    const { left, top } = board.getBoundingClientRect()
    return { x: clientX - left, y: clientY - top }
  }
  const middleOf = (element: Element): Spot => {
    const { height, left, top, width } = element.getBoundingClientRect()
    return spotAt({ clientX: left + width / 2, clientY: top + height / 2 })
  }
  const outputOf = (source: Source) => board.querySelector<HTMLElement>(`[data-source="${source}"]`)

  /** The input that is close enough for the wire to go there, the closest one if there are two. */
  const inputNear = (spot: Spot): { readonly target: Target; readonly at: Spot } | undefined => {
    let found: { readonly target: Target; readonly at: Spot } | undefined
    let within = snaps
    for (const element of board.querySelectorAll<HTMLElement>("[data-target]")) {
      const at = middleOf(element)
      const away = Math.hypot(at.x - spot.x, at.y - spot.y)
      const target = element.dataset["target"]
      if (away < within && isTarget(target)) {
        within = away
        found = { target, at }
      }
    }
    return found
  }

  const release = (how: Dragged): void => {
    if (held?.aimedAt !== undefined) {
      report(how)
    }
    held = undefined
    delete board.dataset["held"]
    wire?.removeAttribute("d")
  }

  board.addEventListener(
    "pointerdown",
    (event) => {
      const socket =
        event.target instanceof Element ? event.target.closest<HTMLElement>("[data-source], [data-target]") : null
      const { linked, source = linked, target } = socket?.dataset ?? {}
      const output = isSource(source) ? outputOf(source) : null
      if (event.button !== 0 || !isSource(source) || output === null) {
        return
      }
      board.setPointerCapture(event.pointerId)
      held = {
        pointer: event.pointerId,
        source,
        from: isTarget(target) ? target : undefined,
        start: middleOf(output),
        pressed: spotAt(event),
        aimedAt: undefined
      }
      wire?.setAttribute("data-wire", output.dataset["wire"] ?? "")
      // Else it would select the text it goes over.
      event.preventDefault()
    },
    { signal }
  )
  board.addEventListener(
    "pointermove",
    (event) => {
      if (held === undefined || event.pointerId !== held.pointer) {
        return
      }
      const { aimedAt, from, pressed, source, start: begin } = held
      const spot = spotAt(event)
      if (aimedAt === undefined && Math.hypot(spot.x - pressed.x, spot.y - pressed.y) < slack) {
        return
      }
      const near = inputNear(spot)
      const end = near?.at ?? spot
      const [out, into] = bend(begin, end)
      wire?.setAttribute("d", `M${begin.x} ${begin.y}C${out.x} ${out.y} ${into.x} ${into.y} ${end.x} ${end.y}`)
      board.dataset["held"] = near === undefined ? "loose" : "over"
      const next = near?.target ?? "nothing"
      if (next !== aimedAt) {
        held.aimedAt = next
        report(Dragged.Aimed({ aim: { source, from, target: near?.target } }))
      }
    },
    { signal }
  )
  board.addEventListener(
    "pointerup",
    (event) => {
      if (event.pointerId === held?.pointer) {
        release(Dragged.Dropped())
      }
    },
    { signal }
  )
  board.addEventListener(
    "pointercancel",
    (event) => {
      if (event.pointerId === held?.pointer) {
        release(Dragged.Cancelled())
      }
    },
    { signal }
  )
  board.ownerDocument.addEventListener(
    "keydown",
    (event) => {
      if (held !== undefined && event.key === "Escape") {
        release(Dragged.Cancelled())
      }
    },
    { signal }
  )
  return { close: () => quiet.abort() }
}

export const DragWires = Mount.makeStream("DragWires", {}, (board: HTMLElement) =>
  Stream.callback<Dragged>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => start(board, (dragged) => Queue.offerUnsafe(queue, dragged))),
      (each) => Effect.sync(() => each.close())
    )
  )
)
