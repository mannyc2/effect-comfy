/**
 * A cable from words on the page to the thing they are about, in the color of
 * what runs through it. Both ends can move, with the page, with a camera or
 * on their own, so it is drawn from where they are on the screen.
 */
import { Array, Effect, Option, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"

interface Point {
  readonly x: number
  readonly y: number
}
type Ends = readonly [from: Point, to: Point]

const swing = 460
// Longer than anything here moves on its own, with the moment that a camera waits before it goes.
const awake = 1500

// Below what stays at the top of the page, and above the edge of the window.
const margin = { top: 76, bottom: 12 }

const ease = (share: number): number => 1 - (1 - share) ** 3
const between = (from: Point, to: Point, share: number): Point => ({
  x: from.x + (to.x - from.x) * share,
  y: from.y + (to.y - from.y) * share
})

/** A place on the screen as `origin` has it. What a camera has moved out of its room is at the edge where it went. */
const within = (room: Element | null, { x, y }: Point, origin: DOMRect): Point => {
  const edges: Partial<DOMRect> = room?.getBoundingClientRect() ?? {}
  const { bottom = Infinity, left = -Infinity, right = Infinity, top = -Infinity } = edges
  return {
    x: Math.min(right, Math.max(left, x)) - origin.left,
    y: Math.min(bottom, Math.max(top, y)) - origin.top
  }
}

type Box = Pick<DOMRect, "bottom" | "left" | "right" | "top">

const holds = (box: Box, { bottom, left, right, top }: Box, by = 0): boolean =>
  box.left - by <= left && box.right + by >= right && box.top - by <= top && box.bottom + by >= bottom

/**
 * What is left of a cable that goes under some boxes and never leaves its row, as a `clip-path`.
 * It isn't under the box that it leads to, or under one that this is in.
 */
export const clipOf = (row: Box, boxes: ReadonlyArray<Box>, end: Box): string => {
  const over = Array.filter(boxes, (box) => !holds(box, end, 1))
  // One in another would be cut out twice, which puts it back.
  const outer = Array.filter(over, (box) => !Array.some(over, (other) => other !== box && holds(other, box)))
  const around = ({ bottom, left, right, top }: Box) =>
    `M${left - row.left} ${top - row.top}H${right - row.left}V${bottom - row.top}H${left - row.left}Z`
  return `path(evenodd, "${Array.join(
    Array.map([row, ...outer], (box) => around(box)),
    ""
  )}")`
}

const start = (svg: SVGSVGElement) => {
  const scope = svg.parentElement ?? svg
  const paths = svg.querySelectorAll("path")
  const plug = svg.querySelector("circle")
  const still = matchMedia("(prefers-reduced-motion: reduce)")
  let chosen: { readonly from: string; readonly to: string } | undefined
  let ends: Ends | undefined
  let swung: { readonly at: number; readonly ends: Ends | undefined } | undefined
  let until = 0
  let frame = 0

  const draw = (now: number): void => {
    frame = 0
    const from = chosen === undefined ? null : scope.querySelector(chosen.from)
    const to = chosen === undefined ? null : scope.querySelector(chosen.to)
    if (from === null || to === null) {
      ends = undefined
      delete svg.dataset["on"]
    } else {
      const origin = svg.getBoundingClientRect()
      const [a, b] = [from.getBoundingClientRect(), to.getBoundingClientRect()]
      // Words that are scrolled away are up there, or down there, and the cable comes from that way.
      const height = Math.min(innerHeight - margin.bottom, Math.max(margin.top, a.top + a.height / 2))
      const one = { x: a.left + a.width / 2 - origin.left, y: height - origin.top }
      // It ends in the middle of a socket, and at the edge of anything else.
      const inset = to.hasAttribute("data-socket") ? b.width / 2 : 0
      const room = to.closest("[data-cable-room]")
      const two = within(room, { x: b.left + inset, y: b.top + b.height / 2 }, origin)
      const share = swung === undefined || still.matches ? 1 : Math.min(1, (now - swung.at) / swing)
      // The first time, it grows out of its socket.
      const [first, second] = swung?.ends ?? [one, one]
      const drawn: Ends = [between(first, one, ease(share)), between(second, two, ease(share))]
      const [{ x, y }, end] = drawn
      const bend = Math.max(40, Math.abs(end.x - x) * 0.5)
      for (const path of paths) {
        path.setAttribute("d", `M${x} ${y}C${x + bend} ${y} ${end.x - bend} ${end.y} ${end.x} ${end.y}`)
      }
      if (room !== null) {
        const boxes = Array.map([...room.querySelectorAll("[data-cable-under]")], (each) =>
          each.getBoundingClientRect()
        )
        svg.style.clipPath = clipOf(origin, boxes, b)
      }
      plug?.setAttribute("cx", `${end.x}`)
      plug?.setAttribute("cy", `${end.y}`)
      svg.dataset["on"] = ""
      ends = drawn
    }
    if (now < until) {
      request()
    }
  }
  const request = (): void => {
    if (frame === 0) {
      frame = requestAnimationFrame((now) => draw(now))
    }
  }
  const wake = (): void => {
    until = performance.now() + awake
    request()
  }
  const drag = (event: Event): void => {
    if (event instanceof PointerEvent && event.buttons > 0) {
      wake()
    }
  }

  const resize = new ResizeObserver(() => wake())
  resize.observe(scope)
  const quiet = new AbortController()
  const { signal } = quiet
  // A file that is dragged over the page moves without a pointer event.
  for (const event of ["scroll", "wheel", "transitionrun", "keydown", "pointerup", "dragover"]) {
    addEventListener(event, () => wake(), { capture: true, passive: true, signal })
  }
  addEventListener("pointermove", (event) => drag(event), { capture: true, passive: true, signal })
  return {
    show: (next: { readonly from: string; readonly to: string }): void => {
      if (next.from !== chosen?.from || next.to !== chosen.to) {
        chosen = next
        swung = { at: performance.now(), ends }
      }
      wake()
    },
    close: (): void => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      quiet.abort()
    }
  }
}

const FollowCable = Mount.make(
  "FollowCable",
  { args: { from: Schema.String, to: Schema.String } },
  (svg: SVGSVGElement, _, changes) =>
    Effect.gen(function* () {
      const cable = yield* Effect.acquireRelease(
        Effect.sync(() => start(svg)),
        (each) => Effect.sync(() => each.close())
      )
      yield* Stream.runForEach(changes, (next) => Effect.sync(() => cable.show(next)))
      return Component.noop
    })
)

/**
 * Draws it over the element that it is in. Both ends are selectors of what is in that element.
 * If it leads into a `data-cable-room`, it ends at the edge of that when its end is out of
 * sight, and goes under each `data-cable-under` in there.
 */
export const Cable = <M>(
  h: Html.H<M>,
  options: { readonly from: string; readonly to: Option.Option<string>; readonly wire: string }
) =>
  h.svg
    .class("cable")
    .attrs({ "aria-hidden": "true", "data-wire": options.wire })
    .onMount(FollowCable({ from: options.from, to: Option.getOrElse(options.to, () => ":not(*)") }))
    .children(h.path.class("cable-casing"), h.path.class("cable-wire"), h.circle.attr("r", "5"))

/** Where a cable leaves the page: a socket, as on a node. */
export const Socket = <M>(h: Html.H<M>, name: string) =>
  h.span.class("socket-end").attrs({ "data-cable": name, "aria-hidden": "true" })
