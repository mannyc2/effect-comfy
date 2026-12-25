/** What can be picked in the code, how the library and the command line name it, and what it is. */
import { type Settings, usual } from "../../export/Settings.ts"
import type { Subject } from "../../tools/picture/Subject.ts"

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
    { value: "rows", code: "rows", note: "from left to right, line by line" },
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
    { value: "og", code: "og", note: "1200 \u{d7} 630, for a link" },
    { value: "square", code: "square", note: "1080 \u{d7} 1080, for a post" },
    { value: "vertical", code: "vertical", note: "1080 \u{d7} 1920, for a phone" }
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

/** How the first picture is drawn, which comes with the page. */
export const firstOf = ({ pictures, title }: Pick<Subject, "pictures" | "title">): Settings => ({
  ...usual(title, pictures.length > 0),
  size: "square"
})
