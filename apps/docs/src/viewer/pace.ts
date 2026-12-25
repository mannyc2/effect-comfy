/** How long the nodes of a workflow take to get to new places, and how far they are by then. The camera keeps up with them. */
import { Curve } from "effect-diagram"

export const duration = 1100

export const shareAt = (ms: number): number => Curve.easeInOut.sample(ms / duration, duration)
