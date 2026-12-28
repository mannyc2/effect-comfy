/** What the search finds of a guide: the guide, each of its steps, and what can go wrong, as someone would type it. */
import { Array, String } from "effect"
import type { Markdown } from "effect/ui/html"
import type { Guide } from "../../src/guides/Guide.ts"
import { DocsRoute } from "../../src/routes.ts"
import type { Entry } from "../../src/search/Entry.ts"
import { isFiller } from "../../src/search/rank.ts"
import { firstSentence } from "../reference/docs.ts"
import { inlineCode, proseOf, type Text } from "./words.ts"

const first = (words: Markdown.Document): string =>
  String.trim(
    Array.join(
      Array.map(firstSentence(words), ({ text }) => text),
      ""
    )
  )

const wordsIn = (text: string): ReadonlyArray<string> =>
  Array.dedupe(
    Array.map(Array.fromIterable(String.matchAll(String.toLowerCase(text), /[\p{L}\p{N}]+/gu)), ([word]) => word)
  )

/** The entry with the words of its text that it doesn't have yet, so that the file stays small. */
const withText = (entry: Entry, blocks: ReadonlyArray<Markdown.Block>): Entry => {
  const has = wordsIn(`${entry.title} ${entry.words ?? ""} ${entry.says ?? ""}`)
  const rest = Array.filter(
    Array.difference(wordsIn(proseOf(blocks)), has),
    (word) => word.length > 2 && !isFiller(word)
  )
  return rest.length === 0 ? entry : { ...entry, text: Array.join(rest, " ") }
}

/** `search` is what readers may call it, and `messages` what they may have been told. */
export const entriesOf = (
  { id, intro, steps, summary, title }: Guide,
  { messages, search }: Pick<Text, "messages" | "search">
): ReadonlyArray<Entry> => {
  const page = DocsRoute.Guide.href({ params: { id } })
  const entry = (name: string, place: string, words: Markdown.Document): Entry => {
    const says = first(words)
    const found: Entry = {
      title: name,
      section: title,
      href: `${page}#${place}`,
      words: Array.join(inlineCode(words.blocks), " "),
      // One that begins with a table has no first sentence.
      ...(says !== "" && { says })
    }
    return withText(found, words.blocks)
  }
  return [
    withText(
      {
        title,
        section: "",
        href: page,
        ...(search !== "" && { about: search }),
        ...(messages !== "" && { words: messages }),
        says: summary,
        isWhole: true
      },
      intro.blocks
    ),
    ...Array.flatMap(steps, ({ id: place, title: name, troubles = [], words }) =>
      troubles.length > 0
        ? Array.map(troubles, (each) => entry(first(each.problem), place, each.words))
        : [entry(name, place, words)]
    )
  ]
}
