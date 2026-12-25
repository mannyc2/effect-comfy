/** How large model files are, by the gallery's notes, which often say it beside the link to a file. */
import { Array, Option, Record, String } from "effect"
import type { ModelFile } from "../../src/data/RecipePage.ts"
import { baseOf } from "../../src/describe/family.ts"

/** Bytes, by a file's name without its folder. */
export type Sizes = Readonly<Record<string, number>>

// The notes count as the system of a computer does. The totals in the gallery's index agree with that.
const units: Sizes = { KB: 2 ** 10, MB: 2 ** 20, GB: 2 ** 30 }

// `[model.safetensors](https://…) (9.14 GB)`, or with ` - 9.14 GB` at the end.
const noted = /\[([^\]\s]+\.(?:safetensors|sft|pth|pt|ckpt|gguf))\]\([^)]*\)\s*(?:\(|- )([\d.]+)\s*(KB|MB|GB)/g

/** The sizes in the text of a saved workflow. */
export const sizesIn = (text: string): Sizes =>
  Record.fromEntries(
    Array.getSomes(
      Array.map(Array.fromIterable(String.matchAll(text, noted)), ([, file = "", count, unit = ""]) =>
        Option.map(Record.get(units, unit), (one) => [baseOf(file), Number(count) * one] as const)
      )
    )
  )

/** The size of all these files, if the notes have each of them. */
export const sizeOf = (models: ReadonlyArray<ModelFile>, sizes: Sizes): Option.Option<number> =>
  Option.map(Option.all(Array.map(models, ({ file }) => Record.get(sizes, baseOf(file)))), (all) =>
    Math.round(Array.reduce(all, 0, (sum, each) => sum + each))
  )
