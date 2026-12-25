/** What someone wants to know of the library before they build on it, for the reference and for the first guide. */
import { listed } from "../describe/summary.ts"
import type { Index } from "./Data.ts"

export const standing = ({ comfys, version }: Pick<Index, "comfys" | "version">): string =>
  `effect-comfy ${version} is an early version, and its API may still change. It is tested against recordings of ComfyUI ${listed(comfys)}.`
