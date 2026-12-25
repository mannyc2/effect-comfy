/** Where the library's code is read. */
import type { Source } from "./Data.ts"

// The build puts `DOCS_REF` in place. Bun, which writes the Markdown pages, reads both from the environment.
const ref: string = import.meta.env?.["DOCS_REF"] ?? import.meta.env?.["GITHUB_SHA"] ?? "main"

export const fileAt = (file: string): string =>
  `https://github.com/mannyc2/effect-comfy/blob/${ref}/packages/effect-comfy/src/${file}`

export const sourceOf = ({ file, from, to }: Source): string => `${fileAt(file)}#L${from}-L${to}`
