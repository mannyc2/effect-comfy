/**
 * What the settings of a recipe do to its cost.
 *
 * **An estimate**, also where the cost it starts from is measured. The time of a
 * step grows with the pixels, the frames and how often the step runs the model,
 * which is right as a rule. Nobody has measured the numbers in front.
 */
import type { Cost, Settings, Task } from "../data/Collection.ts"

interface Load {
  readonly steps: number
  /** In millions. */
  readonly pixels: number
  /** Frames as the model sees them, four in one. */
  readonly frames: number
  /** How often one step runs the model. */
  readonly passes: number
}

const still = (steps: number, pixels: number) => ({ steps, pixels, frames: 1 })

// For a recipe that doesn't say, or that has no sampler.
const usual: Readonly<Record<Task, Omit<Load, "passes">>> = {
  image: still(20, 1),
  edit: still(8, 1),
  follow: still(12, 1),
  fill: still(20, 1),
  enlarge: still(1, 4),
  separate: still(1, 0.6),
  video: { steps: 20, pixels: 0.4, frames: 21 },
  animate: { steps: 12, pixels: 0.4, frames: 21 },
  restage: { steps: 8, pixels: 0.4, frames: 21 },
  sound: still(50, 0.4),
  shape: still(30, 0.8),
  other: still(1, 0.2)
}

// Those that look twice, or three times, before they take a step.
const twice = /^(?:heun|heunpp2|dpm_2|dpm_2_ancestral|dpmpp_2s_ancestral|dpmpp_sde|seeds_2|exp_heun)/
const thrice = /^seeds_3/

export const loadOf = (task: Task, settings: Settings): Load => {
  const { compared = false, frames, height, sampler = "", steps, width } = settings
  return {
    steps: Math.max(1, Math.round(steps ?? usual[task].steps)),
    pixels: width === undefined || height === undefined ? usual[task].pixels : (width * height) / 1_000_000,
    frames: frames === undefined ? usual[task].frames : Math.max(1, Math.ceil(frames / 4)),
    passes: (compared ? 1.8 : 1) * (thrice.test(sampler) ? 3 : twice.test(sampler) ? 2 : 1)
  }
}

/** How much work a step is, next to others of the same model. */
export const workOf = ({ frames, passes, pixels }: Load): number => pixels ** 1.1 * frames * passes

/** Seconds to turn what comes out of the model into pictures. */
export const decodingOf = ({ frames, pixels }: Load): number => pixels * frames * 0.14

/** The memory that the picture takes beside the model, in GB. */
export const roomOf = ({ frames, pixels }: Load): number => pixels * Math.sqrt(frames) * 0.9

/** The cost of a recipe once it is set to something else. */
export const costWith = (cost: Cost, task: Task, before: Settings, after: Settings): Cost => {
  const [from, to] = [loadOf(task, before), loadOf(task, after)]
  return {
    ...cost,
    // A workflow can have several samplers, and the settings are those of one.
    steps: Math.round((cost.steps * to.steps) / from.steps),
    step: (cost.step * workOf(to)) / workOf(from),
    once: cost.once + decodingOf(to) - decodingOf(from),
    memory: cost.memory + roomOf(to) - roomOf(from)
  }
}
