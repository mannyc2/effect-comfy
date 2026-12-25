/** Words of the design page, in which a name in backticks is code, and leads to its part where it has one. */
import { Array, String } from "effect"
import type { Html } from "effect/ui/html"
import { InlineCode } from "../ui/Prose.ts"

/** `names` are those with a part on the page. */
export const said = <M>(h: Html.H<M>, words: string, names: ReadonlyArray<string> = []) =>
  Array.map(String.split(words, "`"), (part, index) => {
    if (index % 2 === 0) {
      return part
    }
    const code = InlineCode(h, { _tag: "InlineCode", value: part })
    return Array.contains(names, part) ? h.a.attr("href", `#${String.toLowerCase(part)}`).children(code) : code
  })
