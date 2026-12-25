/** A run in ComfyUI's time, as `samples/cut/pace.ts` has it play, and the moments at which it is cut off. */
import { Array } from "effect"

export const every = 200
export const moments = Array.makeBy(60, (index) => index * every)

export const steps = { count: 28, lasts: 300 }

const lasts = [
  { part: "loads", type: "MODEL", lasts: 2000 },
  { part: "reads", type: "CONDITIONING", lasts: 600 },
  { part: "steps", type: "LATENT", lasts: steps.count * steps.lasts },
  { part: "saves", type: "IMAGE", lasts: 500 }
] as const

export interface Work {
  readonly part: (typeof lasts)[number]["part"]
  /** The type of what it makes. */
  readonly type: (typeof lasts)[number]["type"]
  readonly from: number
  readonly to: number
}

/** What it does, one thing after the other. */
export const [whole, works] = Array.mapAccum(lasts, 0, (from, { lasts: length, part, type }) => [
  from + length,
  { part, type, from, to: from + length } satisfies Work
])
