/**
 * What moves the camera: a flight to a new frame, a drag, a pinch, the wheel
 * with a key held, and the arrow keys. The page says which frame it wants, and
 * hears which one someone moved it to.
 *
 * The frame is in custom properties of the pane, and `stage.css` turns it into
 * a transform. So the page looks right before any script runs, and at every size.
 */
import { Array, Effect, Equal, FiberHandle, Queue, Record, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import { withoutClick } from "./dragged.ts"
import {
  escort,
  frameThrough,
  itinerary,
  type Lens,
  lensFor,
  type Size,
  transformOf,
  zoomedAt,
  zoomFor
} from "./flight.ts"
import type { Frame } from "./world.ts"

export const FrameOf = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
  most: Schema.Finite
})

export const frameStyle = ({ height, most, width, x, y }: Frame) => ({
  "--x": `${x}`,
  "--y": `${y}`,
  "--w": `${width}`,
  "--h": `${height}`,
  "--most": `${most}`
})

interface Limits {
  /** All there is to see. */
  readonly whole: Frame
  /** The closest that anything needs. */
  readonly closest: number
}

const same = (one: Lens, other: Lens): boolean =>
  Math.abs(one.zoom / other.zoom - 1) < 1e-3 && Math.abs(one.x - other.x) < 0.5 && Math.abs(one.y - other.y) < 0.5

/** Says where the camera is after so many milliseconds, unless it moves again before that. */
type Tell = (where: () => Frame | undefined, after: number) => void

export const SizeOf = Schema.Struct({ width: Schema.Finite, height: Schema.Finite })

/** Where someone moved the camera to, or how large its pane is, at first and whenever that changes. */
export const Seen = Schema.TaggedUnion({ Moved: { frame: FrameOf }, Sized: { size: SizeOf } })

const start = (pane: HTMLElement, limits: Limits, report: Tell, measured: (size: Size) => void) => {
  const worlds = () => pane.querySelectorAll<HTMLElement>(":scope > .world")
  const still = matchMedia("(prefers-reduced-motion: reduce)")
  let size: Size = { width: pane.clientWidth, height: pane.clientHeight }
  let frame: Frame | undefined
  /** The last one that the page heard of. */
  let told: Frame | undefined
  let animations: ReadonlyArray<Animation> = []
  let { closest, whole } = limits

  const seen = (): Lens | undefined => {
    const [world] = worlds()
    if (world === undefined) {
      return undefined
    }
    const matrix = new DOMMatrixReadOnly(getComputedStyle(world).transform)
    return { zoom: matrix.a, x: matrix.e, y: matrix.f }
  }
  const stop = (): void => {
    for (const each of animations) {
      each.cancel()
    }
    animations = []
  }
  const show = (next: Frame): void => {
    frame = next
    for (const [name, value] of Record.toEntries(frameStyle(next))) {
      pane.style.setProperty(name, value)
    }
  }
  const put = (lens: Lens): void => show(frameThrough(lens, size))
  /** Takes the camera from wherever it is, so that a hand can hold it. */
  const hold = (): Lens => {
    const lens = seen() ?? { zoom: 1, x: 0, y: 0 }
    stop()
    put(lens)
    return lens
  }
  const zoomAt = (lens: Lens, at: { readonly x: number; readonly y: number }, times: number): Lens =>
    zoomedAt(lens, at, times, { least: zoomFor(whole, size) * 0.7, most: closest })

  const tell = (after = 0): void => report(() => (told = frame), after)

  const quiet = new AbortController()
  const { signal } = quiet
  const endDrag = withoutClick(signal)
  /** A pointer that rests points at nothing, whatever a flight brings under it. */
  const rest = (): void => {
    pane.dataset["resting"] = ""
  }
  rest()
  pane.addEventListener("pointermove", () => delete pane.dataset["resting"], { signal })
  const pointers = new Map<number, { x: number; y: number }>()
  let isDragging = false
  const spot = (event: PointerEvent | WheelEvent) => {
    const box = pane.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }
  const spread = () => {
    const [one, two = one] = [...pointers.values()]
    return one === undefined || two === undefined
      ? { x: 0, y: 0, apart: 0 }
      : { x: (one.x + two.x) / 2, y: (one.y + two.y) / 2, apart: Math.hypot(one.x - two.x, one.y - two.y) }
  }
  pane.addEventListener(
    "pointerdown",
    (event) => {
      const isOnCanvas = event.target instanceof Element && event.target.closest("[data-number]") === null
      if (event.button === 0 && isOnCanvas) {
        pointers.set(event.pointerId, spot(event))
      }
    },
    { signal }
  )
  const release = (event: PointerEvent): void => {
    pointers.delete(event.pointerId)
    if (isDragging && pointers.size === 0) {
      isDragging = false
      delete pane.dataset["held"]
      endDrag()
      tell()
    }
  }
  pane.addEventListener(
    "pointermove",
    (event) => {
      const last = pointers.get(event.pointerId)
      if (last === undefined) {
        return
      }
      // It was let go where this pane doesn't hear of it, such as beside it.
      if (event.buttons === 0) {
        release(event)
        return
      }
      const next = spot(event)
      if (!isDragging) {
        if (pointers.size === 1 && Math.hypot(next.x - last.x, next.y - last.y) < 5) {
          return
        }
        isDragging = true
        pane.dataset["held"] = ""
        hold()
        for (const id of pointers.keys()) {
          pane.setPointerCapture(id)
        }
      }
      const before = spread()
      pointers.set(event.pointerId, next)
      const after = spread()
      const lens = lensFor(frame ?? whole, size)
      const moved = { ...lens, x: lens.x + after.x - before.x, y: lens.y + after.y - before.y }
      put(before.apart > 0 && after.apart > 0 ? zoomAt(moved, after, after.apart / before.apart) : moved)
    },
    { signal }
  )
  pane.addEventListener("pointerup", (event) => release(event), { signal })
  pane.addEventListener("pointercancel", (event) => release(event), { signal })
  // A plain wheel scrolls the page, as everywhere on it. A pinch on a trackpad comes with the control key.
  pane.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        put(zoomAt(hold(), spot(event), Math.exp(-event.deltaY * (event.ctrlKey && !event.metaKey ? 0.012 : 0.004))))
        tell(140)
      }
    },
    { signal, passive: false }
  )
  pane.addEventListener(
    "keydown",
    (event) => {
      if (event.target !== pane || event.altKey || event.ctrlKey || event.metaKey) {
        return
      }
      const middle = { x: size.width / 2, y: size.height / 2 }
      const stride = 90
      const move = {
        ArrowLeft: (lens: Lens) => ({ ...lens, x: lens.x + stride }),
        ArrowRight: (lens: Lens) => ({ ...lens, x: lens.x - stride }),
        ArrowUp: (lens: Lens) => ({ ...lens, y: lens.y + stride }),
        ArrowDown: (lens: Lens) => ({ ...lens, y: lens.y - stride }),
        "+": (lens: Lens) => zoomAt(lens, middle, 1.35),
        "=": (lens: Lens) => zoomAt(lens, middle, 1.35),
        "-": (lens: Lens) => zoomAt(lens, middle, 1 / 1.35)
      }[event.key]
      // By now the page may have answered another key, such as Escape, with a flight. That is not to be held.
      if (move !== undefined) {
        event.preventDefault()
        put(move(hold()))
        tell(140)
      }
    },
    { signal }
  )
  const resize = new ResizeObserver(() => {
    size = { width: pane.clientWidth, height: pane.clientHeight }
    measured(size)
  })
  resize.observe(pane)

  return {
    limit: (next: Limits): void => {
      ;({ closest, whole } = next)
    },
    fly: (next: Frame, isEscort: boolean): void => {
      // A hand that holds the camera says where it is once it lets go, and by the time the page has that it can be further on.
      if (isDragging || Equal.equals(next, told)) {
        return
      }
      const from = animations.length > 0 ? seen() : frame === undefined ? undefined : lensFor(frame, size)
      stop()
      // What a hand wrote in the styles stays there whatever the page writes, so this has to write it too.
      show(next)
      told = undefined
      report(() => undefined, 0)
      const to = lensFor(next, size)
      if (from === undefined || still.matches || same(from, to)) {
        return
      }
      rest()
      const { duration, lenses } = (isEscort ? escort : itinerary)(from, to, size)
      const transform = Array.map(lenses, (lens) => transformOf(lens))
      animations = Array.map([...worlds()], (world) => world.animate({ transform }, { duration }))
      const [first] = animations
      if (first !== undefined) {
        first.onfinish = () => (animations = [])
      }
    },
    close: (): void => {
      stop()
      resize.disconnect()
      quiet.abort()
    }
  }
}

/** Follows the frame that the page asks for, and gives each one that someone moves the camera to, and the size of the pane. */
export const MoveCamera = Mount.makeStream(
  "MoveCamera",
  {
    args: {
      frame: FrameOf,
      whole: FrameOf,
      closest: Schema.Finite,
      /** The nodes are on their way to new places. */
      isEscort: Schema.Boolean
    }
  },
  (pane: HTMLElement, args, changes) =>
    Stream.callback<typeof Seen.Type>((queue) => {
      const say = (where: () => Frame | undefined) =>
        Effect.sync(() => {
          const frame = where()
          if (frame !== undefined) {
            Queue.offerUnsafe(queue, Seen.cases.Moved.make({ frame }))
          }
        })
      return Effect.gen(function* () {
        const run = yield* FiberHandle.runtime(yield* FiberHandle.make<void>())()
        const camera = yield* Effect.acquireRelease(
          Effect.sync(() =>
            start(
              pane,
              args,
              (where, after) => void run(Effect.delay(say(where), after)),
              (size) => void Queue.offerUnsafe(queue, Seen.cases.Sized.make({ size }))
            )
          ),
          (each) => Effect.sync(() => each.close())
        )
        yield* Stream.runForEach(changes, ({ closest, frame, isEscort, whole }) =>
          Effect.sync(() => {
            camera.limit({ closest, whole })
            camera.fly(frame, isEscort)
          })
        )
      })
    })
)
