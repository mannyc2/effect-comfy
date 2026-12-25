/** What can be picked in the code, how the library and the command line name it, and what it is. */
import type { Settings } from "../../export/Settings.ts"

export const fields = ["arrangement", "look", "colors", "size", "ground"] as const
export type Field = (typeof fields)[number]

interface Named<A> {
  readonly value: A
  /** As it is written after `Layout.` and the like. */
  readonly code: string
  readonly note: string
}

export const choices: { readonly [K in Field]: ReadonlyArray<Named<Settings[K]>> } = {
  arrangement: [
    { value: "tidy", code: "tidy", note: "the easiest to read" },
    { value: "saved", code: "saved", note: "as its author left it" },
    { value: "steps", code: "steps", note: "a column for each step" },
    { value: "cards", code: "cards", note: "names in place of wires" }
  ],
  look: [
    { value: "nodes2", code: "nodes2", note: "Nodes 2.0" },
    { value: "classic", code: "classic", note: "the classic canvas" }
  ],
  colors: [
    { value: "dark", code: "dark", note: "ComfyUI’s own" },
    { value: "light", code: "light", note: "ComfyUI’s light one" }
  ],
  size: [
    { value: "og", code: "og", note: "for a link" },
    { value: "square", code: "square", note: "for a post" },
    { value: "vertical", code: "vertical", note: "for a phone" }
  ],
  ground: [
    { value: "picture", code: "picture()", note: "what the workflow made" },
    { value: "aurora", code: "aurora()", note: "clouds of light" },
    { value: "gradient", code: "gradient()", note: "one color into another" },
    { value: "dots", code: "dots", note: "small dots" },
    { value: "blueprint", code: "blueprint", note: "thin lines" }
  ]
}

/** What there is to pick for one of them. */
export const optionsOf = (field: Field): ReadonlyArray<Named<string>> => choices[field]
