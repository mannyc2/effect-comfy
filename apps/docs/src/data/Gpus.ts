/**
 * Graphics cards.
 *
 * The speeds are next to an RTX 4090's, for a step of a diffusion model. They
 * are the middle of what people have measured with FLUX.1, Wan 2.2 and SDXL,
 * so they are guesses for all else. A reader's own runs put them right.
 */
import { Array, Option, Schema } from "effect"
import type { Machine } from "../estimate/fit.ts"

export { type Fit, fitOf } from "../estimate/fit.ts"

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

export interface Gpu extends Machine {
  readonly id: GpuId
  readonly name: string
  /** The name in a sentence, after `on`. */
  readonly called: string
}

/** The memory of the computer that a card is in, in GB, until someone says what theirs has. */
export const usualRam = 32

const gpu = (id: GpuId, article: "a" | "an", name: string, speed: number, memory: number): Gpu => ({
  id,
  name,
  called: `${article} ${name}`,
  speed,
  memory,
  ram: usualRam,
  isShared: false
})

export const gpus: Array.NonEmptyReadonlyArray<Gpu> = [
  gpu("rtx-3060", "an", "RTX 3060", 0.17, 12),
  gpu("rtx-4060", "an", "RTX 4060", 0.22, 8),
  gpu("rtx-4070", "an", "RTX 4070", 0.4, 12),
  gpu("rtx-3090", "an", "RTX 3090", 0.48, 24),
  gpu("rtx-4080", "an", "RTX 4080", 0.65, 16),
  gpu("rtx-4090", "an", "RTX 4090", 1, 24),
  gpu("rtx-5080", "an", "RTX 5080", 0.75, 16),
  gpu("rtx-5090", "an", "RTX 5090", 1.35, 32),
  gpu("rtx-6000-ada", "an", "RTX 6000 Ada", 1, 48),
  gpu("a100", "an", "A100", 0.85, 40),
  gpu("h100", "an", "H100", 1.7, 80),
  { ...gpu("m3-max", "an", "M3 Max", 0.12, 64), ram: 64, isShared: true }
]

/** The one that a page starts with, before you say what you have. */
export const usual: GpuId = "rtx-4070"

export const gpuOf = (id: GpuId): Gpu =>
  Option.getOrElse(
    Array.findFirst(gpus, (each) => each.id === id),
    () => gpus[0]
  )
