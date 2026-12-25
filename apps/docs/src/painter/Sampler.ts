/**
 * What a sampler's settings do to a picture. A real one starts from noise and
 * takes it away in steps, large shapes first. Few steps leave the shapes
 * unsettled; guidance (`cfg`) says how hard each step is pushed toward the
 * prompt.
 */
import type { Vec4 } from "./Layout.ts"

export interface Settings {
  readonly seed: number
  readonly width: number
  readonly height: number
  readonly steps: number
  readonly step: number
  readonly cfg: number
}

/** The last pass's numbers. */
export interface Sampled {
  readonly run: Vec4
  readonly guide: Vec4
  readonly latent: readonly [across: number, up: number]
}

const clamp = (x: number) => Math.min(1, Math.max(0, x))

/** How settled a picture is after all of its steps: 0.6 after one, 0.95 after eight, and all but whole from twenty. */
export const settledAfter = (steps: number): number => 1 - 0.55 * Math.exp(-steps / 3.2)

/** How closely a picture keeps to its prompt: not at all at a `cfg` of 1 or less, wholly from about 6. */
export const faithAt = (cfg: number): number => {
  const x = clamp((cfg - 1) / 5)
  return x * x * (3 - 2 * x)
}

export const sampled = (settings: Settings): Sampled => {
  const { cfg, height, seed, step, steps, width } = settings
  const done = clamp(step / steps)
  const under = 1 - faithAt(cfg)
  const over = Math.min(1.35, Math.max(0, (cfg - 7) / 8) ** 1.7)
  const settled = settledAfter(steps) * done ** 0.9 * (1 - 0.14 * under)
  return {
    run: [settled, 0.55 * (1 - done) ** 2.2, done, Math.abs(seed) % 9973],
    guide: [(1 - 0.42 * under) * (1 + 0.16 * over), (1 - 0.55 * under) * (1 + 0.55 * over), over, under],
    latent: [width / 8, height / 8]
  }
}
