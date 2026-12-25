/** A map of the collection, on which what is alike is close. */
import { Array } from "effect"
import type { Close } from "../../src/describe/likeness.ts"

interface Body {
  x: number
  y: number
  dx: number
  dy: number
}

const rounded = (value: number) => Math.round(value * 10_000) / 10_000

/**
 * A place for each workflow, from 0 to 1 both ways: the alike pull at each
 * other, and all push each other away. It starts from a spiral, so the same
 * collection always gets the same map.
 */
export const places = (
  near: ReadonlyArray<ReadonlyArray<Close>>,
  rounds = 500
): ReadonlyArray<{ readonly x: number; readonly y: number }> => {
  const golden = Math.PI * (3 - Math.sqrt(5))
  const bodies = Array.map(near, (_, index): Body => {
    const out = Math.sqrt(index + 0.5)
    return { x: Math.cos(index * golden) * out, y: Math.sin(index * golden) * out, dx: 0, dy: 0 }
  })
  for (let round = 0; round < rounds; round++) {
    const heat = 1.6 * (1 - round / rounds) ** 2 + 0.01
    for (const [index, body] of bodies.entries()) {
      for (const other of bodies) {
        const [x, y] = [body.x - other.x, body.y - other.y]
        const square = x * x + y * y + 0.05
        body.dx += (x / square) * 0.9
        body.dy += (y / square) * 0.9
      }
      // Toward the middle, so that a workflow like no other stays on the map.
      body.dx -= body.x * 0.045
      body.dy -= body.y * 0.045
      for (const { index: at, likeness } of near[index] ?? []) {
        const other = bodies[at]
        if (other !== undefined) {
          const pull = likeness * 0.55
          const [x, y] = [other.x - body.x, other.y - body.y]
          body.dx += x * pull
          body.dy += y * pull
          other.dx -= x * pull
          other.dy -= y * pull
        }
      }
    }
    for (const body of bodies) {
      const speed = Math.hypot(body.dx, body.dy)
      const step = speed === 0 ? 0 : Math.min(speed, heat) / speed
      body.x += body.dx * step
      body.y += body.dy * step
      body.dx = 0
      body.dy = 0
    }
  }
  const across = Array.map(bodies, ({ x }) => x)
  const down = Array.map(bodies, ({ y }) => y)
  const [left, right] = [Math.min(...across), Math.max(...across)]
  const [top, bottom] = [Math.min(...down), Math.max(...down)]
  return Array.map(bodies, ({ x, y }) => ({
    x: rounded((x - left) / (right - left || 1)),
    y: rounded((y - top) / (bottom - top || 1))
  }))
}
