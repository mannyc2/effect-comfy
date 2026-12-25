/** What the search finds of a guide: the guide, each of its steps, and what can go wrong, as someone would type it. */
import { Array, String } from "effect"
import type { Markdown } from "effect/ui/html"
import type { Guide } from "../../src/guides/Guide.ts"
import { DocsRoute } from "../../src/routes.ts"
import type { Entry } from "../../src/search/Entry.ts"
import { firstSentence } from "../reference/docs.ts"
import { inlineCode } from "./words.ts"

const first = (words: Markdown.Document): string =>
  String.trim(
    Array.join(
      Array.map(firstSentence(words), ({ text }) => text),
      ""
    )
  )

export const entriesOf = ({ id, steps, summary, title }: Guide): ReadonlyArray<Entry> => {
  const page = DocsRoute.Guide.href({ params: { id } })
  const entry = (name: string, place: string, words: Markdown.Document): Entry => {
    const says = first(words)
    return {
      title: name,
      section: title,
      href: `${page}#${place}`,
      words: Array.join(inlineCode(words.blocks), " "),
      // One that begins with a table has no first sentence.
      ...(says !== "" && { says })
    }
  }
  return [
    { title, section: "", href: page, says: summary, isWhole: true },
    ...Array.flatMap(steps, ({ id: place, title: name, troubles = [], words }) =>
      troubles.length > 0
        ? Array.map(troubles, (each) => entry(first(each.problem), place, each.words))
        : [entry(name, place, words)]
    )
  ]
}
