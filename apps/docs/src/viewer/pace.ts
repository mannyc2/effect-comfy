/** How long the nodes of a workflow take to get to new places, and how far they are by then. The camera keeps up with them. */
import { Array } from "effect"
import { Curve } from "effect-diagram"

export const duration = 850

export const shareAt = (ms: number): number => Curve.easeInOut.sample(ms / duration, duration)

const steps = 24

/** The same for a stylesheet. */
export const pace = `linear(${Array.join(
  Array.map(Array.range(0, steps), (step) => `${Math.round(shareAt((step / steps) * duration) * 1e4) / 1e4}`),
  ", "
)})`
