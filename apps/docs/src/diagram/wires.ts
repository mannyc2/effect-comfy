/** The color of a type in a drawing on paper: a little deeper than on the canvas, to be seen. */
import { Array, Number, Option, Record, String } from "effect"
import type { Scene } from "effect-diagram"

const colors: Record.ReadonlyRecord<string, string> = {
  MODEL: "#b39ddb",
  CLIP: "#ffd500",
  VAE: "#ff6e6e",
  CONDITIONING: "#ffa931",
  LATENT: "#ff9cf9",
  IMAGE: "#64b5f6",
  MASK: "#81c784"
}
const other = "#a3a3a3"
const paper = { light: "#ecedf0", dark: "#2a2b2f" } as const

const partsOf = (color: string): ReadonlyArray<number> =>
  Array.map([1, 3, 5], (at) => globalThis.Number.parseInt(String.slice(color, at, at + 2), 16))

/** So much of one color, and the rest of another. */
export const mixed = (color: string, share: number, ground: string): string =>
  `#${Array.join(
    Array.map(Array.zip(partsOf(color), partsOf(ground)), ([one, two]) =>
      String.padStart(
        Number.clamp(Math.round(one * share + two * (1 - share)), { minimum: 0, maximum: 255 }).toString(16),
        2,
        "0"
      )
    ),
    ""
  )}`

/** The color of a type, or a trace of it for what is only half there. */
export const wireOnPaper = (type: string, strength = 1): Scene.Swatch => {
  const color = Option.getOrElse(Record.get(colors, type), () => other)
  return {
    light: mixed(color, 0.72 * strength, paper.light),
    dark: mixed(color, 0.78 * strength, paper.dark)
  }
}
