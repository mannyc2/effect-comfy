/**
 * How the camera gets from one place to another: it backs off as far as it
 * must to keep the way in sight, and comes down on the other end.
 *
 * Jarke van Wijk and Wim Nuij, Smooth and efficient zooming and panning, 2003.
 */
import { Array } from "effect"
import { duration, shareAt } from "./pace.ts"
import type { Frame } from "./world.ts"

export interface Size {
  readonly width: number
  readonly height: number
}

/** What a camera does to the world: scales it, and then moves it by `x` and `y`. */
export interface Lens {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

export const zoomFor = ({ height, most, width }: Frame, pane: Size): number =>
  Math.min(most, pane.width / width, pane.height / height)

export const lensFor = (frame: Frame, pane: Size): Lens => {
  const zoom = zoomFor(frame, pane)
  return { zoom, x: pane.width / 2 - frame.x * zoom, y: pane.height / 2 - frame.y * zoom }
}

/** What a pane of this size shows through the lens, as a frame that gives the same lens again. */
export const frameThrough = ({ x, y, zoom }: Lens, pane: Size): Frame => ({
  x: (pane.width / 2 - x) / zoom,
  y: (pane.height / 2 - y) / zoom,
  width: pane.width / zoom,
  height: pane.height / zoom,
  most: zoom
})

const overlap = (one: number, length: number, other: number, room: number): number =>
  Math.max(0, Math.min(one + length / 2, other + room / 2) - Math.max(one - length / 2, other - room / 2))

/** How much of a thing is in sight, from 0 to 1, in a pane of this size that shows this frame. */
export const shareInSight = (frame: Frame, pane: Size, thing: Omit<Frame, "most">): number => {
  const seen = frameThrough(lensFor(frame, pane), pane)
  const across = overlap(thing.x, thing.width, seen.x, seen.width)
  const down = overlap(thing.y, thing.height, seen.y, seen.height)
  return (across * down) / (thing.width * thing.height)
}

/** This many times closer, or as far as it may go. What is at this point of the pane stays there. */
export const zoomedAt = (
  lens: Lens,
  at: { readonly x: number; readonly y: number },
  times: number,
  { least, most }: { readonly least: number; readonly most: number }
): Lens => {
  const zoom = Math.min(most, Math.max(least, lens.zoom * times))
  const share = zoom / lens.zoom
  return { zoom, x: at.x - (at.x - lens.x) * share, y: at.y - (at.y - lens.y) * share }
}

// How much backing off is worth next to moving sideways. The paper finds 1.42 on average, for maps.
const rho = 1.25

interface Flight {
  /** How far it is, for the eye. */
  readonly length: number
  /** The lens at a share of the way. */
  readonly at: (share: number) => Lens
}

export const flight = (from: Lens, to: Lens, pane: Size): Flight => {
  const middle = ({ x, y, zoom }: Lens) => ({
    x: (pane.width / 2 - x) / zoom,
    y: (pane.height / 2 - y) / zoom,
    span: pane.width / zoom
  })
  const [start, end] = [middle(from), middle(to)]
  const [across, down] = [end.x - start.x, end.y - start.y]
  const distance = Math.hypot(across, down)
  const lens = (x: number, y: number, span: number): Lens => {
    const zoom = pane.width / span
    return { zoom, x: pane.width / 2 - x * zoom, y: pane.height / 2 - y * zoom }
  }
  if (distance < 1e-3 * Math.min(start.span, end.span)) {
    const length = Math.abs(Math.log(end.span / start.span)) / rho
    return { length, at: (share) => lens(end.x, end.y, start.span * (end.span / start.span) ** share) }
  }
  const bend = (span: number, sign: number) => {
    const slope = (end.span ** 2 - start.span ** 2 + sign * rho ** 4 * distance ** 2) / (2 * span * rho ** 2 * distance)
    return Math.log(Math.sqrt(slope ** 2 + 1) - slope)
  }
  const [first, last] = [bend(start.span, 1), bend(end.span, -1)]
  const length = (last - first) / rho
  return {
    length: Math.abs(length),
    at: (share) => {
      const s = share * length
      const gone =
        (start.span / (rho ** 2 * distance)) * (Math.cosh(first) * Math.tanh(rho * s + first) - Math.sinh(first))
      return lens(
        start.x + across * gone,
        start.y + down * gone,
        (start.span * Math.cosh(first)) / Math.cosh(rho * s + first)
      )
    }
  }
}

/** The way there in small steps, for the browser to go along, and how long it takes in milliseconds. */
interface Itinerary {
  readonly lenses: ReadonlyArray<Lens>
  readonly duration: number
}

const ease = (share: number): number => (share < 0.5 ? 4 * share ** 3 : 1 - (-2 * share + 2) ** 3 / 2)

const steps = 32

export const itinerary = (from: Lens, to: Lens, pane: Size): Itinerary => {
  const { at, length } = flight(from, to, pane)
  return {
    lenses: [...Array.makeBy(steps, (step) => at(ease(step / steps))), to],
    duration: Math.min(1150, Math.max(320, 330 + 330 * length))
  }
}

/**
 * The way there next to nodes that go to new places meanwhile. What the camera
 * shows goes straight from one frame to the other, as each node does, so that
 * what is in sight on both ends is in sight all the way.
 */
export const escort = (from: Lens, to: Lens, pane: Size): Itinerary => {
  const [first, last] = [frameThrough(from, pane), frameThrough(to, pane)]
  const at = (share: number): Lens => {
    const between = (one: number, other: number) => one + (other - one) * share
    const width = between(first.width, last.width)
    const zoom = pane.width / width
    return {
      zoom,
      x: pane.width / 2 - between(first.x, last.x) * zoom,
      y: pane.height / 2 - between(first.y, last.y) * zoom
    }
  }
  return { lenses: [...Array.makeBy(steps, (step) => at(shareAt((step / steps) * duration))), to], duration }
}

export const transformOf = ({ x, y, zoom }: Lens): string => `translate(${x}px, ${y}px) scale(${zoom})`
