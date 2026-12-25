/**
 * Graphics cards, and what a recipe takes on each.
 *
 * The speeds are next to an RTX 4090's, for a step of a diffusion model. They
 * are estimates, as the costs they are applied to are.
 */
import { Array, Option, Schema } from "effect"
import type { Cost } from "./Collection.ts"

export const GpuId = Schema.Literals([
  "rtx-3060",
  "rtx-4060",
  "rtx-4070",
  "rtx-3090",
  "rtx-4080",
  "rtx-4090",
  "rtx-5080",
  "rtx-5090",
  "rtx-6000-ada",
  "a100",
  "h100",
  "m3-max"
])
export type GpuId = typeof GpuId.Type

export interface Gpu {
  readonly id: GpuId
  readonly name: string
  /** The name in a sentence, after `on`. */
  readonly called: string
  readonly speed: number
  /** In GB. */
  readonly memory: number
}

const gpu = (id: GpuId, article: "a" | "an", name: string, speed: number, memory: number): Gpu => ({
  id,
  name,
  called: `${article} ${name}`,
  speed,
  memory
})

export const gpus: Array.NonEmptyReadonlyArray<Gpu> = [
  gpu("rtx-3060", "an", "RTX 3060", 0.28, 12),
  gpu("rtx-4060", "an", "RTX 4060", 0.33, 8),
  gpu("rtx-4070", "an", "RTX 4070", 0.5, 12),
  gpu("rtx-3090", "an", "RTX 3090", 0.58, 24),
  gpu("rtx-4080", "an", "RTX 4080", 0.72, 16),
  gpu("rtx-4090", "an", "RTX 4090", 1, 24),
  gpu("rtx-5080", "an", "RTX 5080", 0.8, 16),
  gpu("rtx-5090", "an", "RTX 5090", 1.4, 32),
  gpu("rtx-6000-ada", "an", "RTX 6000 Ada", 0.95, 48),
  gpu("a100", "an", "A100", 1, 40),
  gpu("h100", "an", "H100", 2, 80),
  gpu("m3-max", "an", "M3 Max", 0.15, 64)
]

/** The one that a page starts with, before you say what you have. */
export const usual: GpuId = "rtx-4070"

export const gpuOf = (id: GpuId): Gpu =>
  Option.getOrElse(
    Array.findFirst(gpus, (each) => each.id === id),
    () => gpus[0]
  )

/** A run on one card. */
export interface Fit {
  /** Seconds, with the model files in memory. */
  readonly seconds: number
  /** Seconds more, the first time. */
  readonly load: number
  /** It is slower than the card is, because a part of the model waits in the computer's memory. */
  readonly squeezed: boolean
  /** It runs at all. */
  readonly fits: boolean
}

// ComfyUI keeps the part of a model that has no room in the computer's own memory. Past this it gives up.
const most = 2.2

export const fitOf = ({ load, memory, once, step, steps }: Cost, { memory: room, speed }: Gpu): Fit => {
  const over = Math.max(0, memory / room - 1)
  return {
    seconds: ((once + step * steps) / speed) * (1 + 1.5 * over),
    load,
    squeezed: over > 0,
    fits: memory <= room * most
  }
}
