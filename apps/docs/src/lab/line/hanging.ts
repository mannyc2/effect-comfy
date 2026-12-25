/** A cable that hangs, swings and falls, by Verlet's method: each point goes on as it went, and is then put back at its distance from the next. */
import { Array, Option } from "effect"

export interface Point {
  readonly x: number
  readonly y: number
}

/** Where an end is held, and the way it leads out of there. */
export interface Hold extends Point {
  readonly out: Point
}

const steps = 120
const gravity = 2600
const drag = 0.988
const rounds = 18
/** A plug weighs as much as this many points. */
const plug = 7

/** A point of the cable, and where it was a step ago. */
interface Knot {
  x: number
  y: number
  wasX: number
  wasY: number
}

const put = (knot: Knot, { x, y }: Point): void => {
  Object.assign(knot, { x, y, wasX: x, wasY: y })
}

export class Hanging {
  private readonly knots: Array.NonEmptyReadonlyArray<Knot>
  private readonly pairs: ReadonlyArray<readonly [one: Knot, next: Knot]>
  private rest = 0

  constructor(count: number, from: Point, to: Point) {
    this.knots = Array.makeBy(count, (index) => {
      const part = index / (count - 1)
      const [x, y] = [from.x + (to.x - from.x) * part, from.y + (to.y - from.y) * part]
      return { x, y, wasX: x, wasY: y }
    })
    this.pairs = Array.zip(this.knots, Array.drop(this.knots, 1))
  }

  set length(length: number) {
    this.rest = length / this.pairs.length
  }

  private at(index: number): Knot {
    return Option.getOrElse(Array.get(this.knots, index), () => Array.lastNonEmpty(this.knots))
  }

  /** Holds an end, and the point beside it, so that the cable leaves straight. */
  private hold(end: Hold, first: number, second: number): void {
    put(this.at(first), end)
    put(this.at(second), { x: end.x + end.out.x * this.rest, y: end.y + end.out.y * this.rest })
  }

  /** Gives the loose end a push. */
  push({ x, y }: Point): void {
    const last = Array.lastNonEmpty(this.knots)
    last.wasX = last.x - x / steps
    last.wasY = last.y - y / steps
  }

  /** Moves all by one step. An end that nobody holds hangs from the other. */
  private step(from: Hold, to: Hold | undefined, floor: number): void {
    const last = this.knots.length - 1
    const end = Array.lastNonEmpty(this.knots)
    for (const knot of this.knots) {
      const { wasX, wasY, x, y } = knot
      const onFloor = y >= floor - 0.5
      knot.x = x + (x - wasX) * (onFloor ? 0.7 : drag)
      knot.y = y + (y - wasY) * drag + gravity / steps ** 2
      knot.wasX = x
      knot.wasY = y
    }
    const holdEnds = () => {
      this.hold(from, 0, 1)
      if (to !== undefined) {
        this.hold(to, last, last - 1)
      }
    }
    for (let round = 0; round < rounds; round++) {
      holdEnds()
      for (const [one, next] of this.pairs) {
        const [dx, dy] = [next.x - one.x, next.y - one.y]
        const distance = Math.hypot(dx, dy) || 1e-6
        const isPlug = next === end && to === undefined
        const [mine, its] = isPlug ? [plug / (plug + 1), 1 / (plug + 1)] : [0.5, 0.5]
        const off = (distance - this.rest) / distance
        one.x += dx * off * mine
        one.y += dy * off * mine
        next.x -= dx * off * its
        next.y -= dy * off * its
      }
      for (const knot of this.knots) {
        knot.y = Math.min(knot.y, floor)
      }
    }
    holdEnds()
  }

  /** Lets some time go by, and tells how fast the fastest point goes, in pixels a second. */
  advance(seconds: number, from: Hold, to: Hold | undefined, floor: number): number {
    for (let left = Math.max(1, Math.round(seconds * steps)); left > 0; left--) {
      this.step(from, to, floor)
    }
    return (
      Array.reduce(this.knots, 0, (most, { wasX, wasY, x, y }) => Math.max(most, Math.hypot(x - wasX, y - wasY))) *
      steps
    )
  }

  /** The place at `share` of the way along it. */
  along(share: number): Point {
    const at = Math.min(1, Math.max(0, share)) * this.pairs.length
    const index = Math.min(this.pairs.length - 1, Math.floor(at))
    const [one, other] = [this.at(index), this.at(index + 1)]
    const part = at - index
    return { x: one.x + (other.x - one.x) * part, y: one.y + (other.y - one.y) * part }
  }

  /** The way its end points. */
  get heading(): number {
    const [end, before] = [Array.lastNonEmpty(this.knots), this.at(this.knots.length - 3)]
    return Math.atan2(end.y - before.y, end.x - before.x)
  }

  /** A path through its points, round at each. */
  get path(): string {
    const { x: startX, y: startY } = this.at(0)
    let path = `M${startX.toFixed(1)} ${startY.toFixed(1)}`
    for (let index = 1; index < this.pairs.length; index++) {
      const [one, other] = [this.at(index), this.at(index + 1)]
      const isLast = index === this.pairs.length - 1
      const to = isLast ? other : { x: (one.x + other.x) / 2, y: (one.y + other.y) / 2 }
      path += `Q${one.x.toFixed(1)} ${one.y.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`
    }
    return path
  }
}
