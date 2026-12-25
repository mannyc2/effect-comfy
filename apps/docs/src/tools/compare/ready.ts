/**
 * Pairs that are worth a look, which the build compares ahead of time. The
 * first one is what the page shows when nobody chose any.
 */
import { Array } from "effect"

export interface Ready {
  readonly a: string
  readonly b: string
}

export const ready: Array.NonEmptyReadonlyArray<Ready> = [
  { a: "qwen-image-2512", b: "qwen-image-turbo" },
  { a: "flux3-klein-t2i", b: "flux3-klein-distilled-t2i" },
  { a: "flux-dev-checkpoint-example", b: "flux-schnell" },
  { a: "ltx2-t2v", b: "ltx2-t2v-distilled" },
  { a: "z-image-turbo", b: "z-image-turbo-int8" }
]

export const isReady = (a: string, b: string): boolean => Array.some(ready, (each) => each.a === a && each.b === b)

/** Where the comparison of such a pair is. */
export const fileOf = (a: string, b: string): string => `compare/${a}..${b}`
