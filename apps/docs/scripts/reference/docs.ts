/** The text of a comment as a page shows it: Markdown whose names lead to what they name. */
import { Array, Match, Option, Predicate, Record, String } from "effect"
import { type Markdown, MarkdownParser } from "effect/ui/html"
import type { Sentence } from "../../src/reference/Data.ts"

/** Where the name in some inline code leads, if anywhere. */
export type Find = (code: string) => Option.Option<string>

const linked = (inlines: ReadonlyArray<Markdown.Inline>, find: Find): ReadonlyArray<Markdown.Inline> =>
  Array.map(inlines, (inline) =>
    Match.value(inline).pipe(
      Match.withReturnType<Markdown.Inline>(),
      Match.tag("InlineCode", (code) =>
        Option.match(find(code.value), {
          onNone: () => code,
          onSome: (url) => ({ _tag: "Link", url, title: Option.none(), content: [code] })
        })
      ),
      Match.tag("Emphasis", "Strong", "Strikethrough", (marked) => ({
        ...marked,
        content: linked(marked.content, find)
      })),
      Match.orElse((other) => other)
    )
  )

const linkedBlocks = (blocks: ReadonlyArray<Markdown.Block>, find: Find): ReadonlyArray<Markdown.Block> =>
  Array.map(blocks, (block) =>
    Match.value(block).pipe(
      Match.withReturnType<Markdown.Block>(),
      Match.tag("Heading", "Paragraph", (words) => ({ ...words, content: linked(words.content, find) })),
      Match.tag("Blockquote", (quote) => ({ ...quote, blocks: linkedBlocks(quote.blocks, find) })),
      Match.tag("List", (list) => ({
        ...list,
        items: Array.map(list.items, (item) => ({ ...item, blocks: linkedBlocks(item.blocks, find) }))
      })),
      Match.orElse((other) => other)
    )
  )

export const documentOf = (text: string, find: Find): Markdown.Document => {
  const { document } = MarkdownParser.parseMarkdownLenient(
    String.replaceAll(text, /\{@link ([^}\s]+)[^}]*\}/g, "`$1`"),
    {
      islands: {}
    }
  )
  return { blocks: linkedBlocks(document.blocks, find) }
}

const capitalized = (text: string) => String.capitalize(String.trimStart(text))

/** An item that says what one thing is: `name`, a colon and the rest. */
const definitionIn = (
  item: Markdown.ListItem,
  names: ReadonlyArray<string>
): Option.Option<{ readonly name: string; readonly blocks: ReadonlyArray<Markdown.Block> }> => {
  const [first, ...others] = item.blocks
  if (!Predicate.isTagged(first, "Paragraph")) {
    return Option.none()
  }
  const [term, lead, ...rest] = first.content
  const code = Predicate.isTagged(term, "Link") ? term.content[0] : term
  return Predicate.isTagged(code, "InlineCode") &&
    Predicate.isTagged(lead, "Text") &&
    /^:\s/.test(lead.value) &&
    Array.contains(names, code.value)
    ? Option.some({
        name: code.value,
        blocks: [
          { ...first, content: [{ ...lead, value: capitalized(String.replace(lead.value, /^:\s+/, "")) }, ...rest] },
          ...others
        ]
      })
    : Option.none()
}

/**
 * Takes the lists out of a text that say what each field is, or each case, for
 * the page to say it beside the field. A list about anything else stays.
 */
export const takeOut = (document: Markdown.Document, names: ReadonlyArray<string>) => {
  const found: Array<readonly [name: string, document: Markdown.Document]> = []
  const blocks: Array<Markdown.Block> = []
  for (const block of document.blocks) {
    const definitions = Predicate.isTagged(block, "List")
      ? Array.map(block.items, (item) => definitionIn(item, names))
      : []
    const taken = Array.getSomes(definitions)
    if (taken.length === 0 || taken.length < definitions.length) {
      blocks.push(block)
      continue
    }
    for (const { blocks: own, name } of taken) {
      found.push([name, { blocks: own }])
    }
    // What led into the list ends there.
    const last = blocks.at(-1)
    const end = Predicate.isTagged(last, "Paragraph") ? last.content.at(-1) : undefined
    if (Predicate.isTagged(last, "Paragraph") && Predicate.isTagged(end, "Text")) {
      blocks[blocks.length - 1] = {
        ...last,
        content: [...last.content.slice(0, -1), { ...end, value: String.replace(end.value, /:\s*$/, ".") }]
      }
    }
  }
  return { document: { blocks }, found: new Map(found) }
}

const partsOf = (inlines: ReadonlyArray<Markdown.Inline>, to: Option.Option<string>): Sentence =>
  Array.flatMap(inlines, (inline) =>
    Match.value(inline).pipe(
      Match.withReturnType<Sentence>(),
      Match.tag("Text", ({ value }) => [{ text: value }]),
      Match.tag("InlineCode", ({ value }) => [{ text: value, code: true, ...Record.getSomes({ to }) }]),
      Match.tag("Link", ({ content, url }) => partsOf(content, Option.some(url))),
      Match.tag("Emphasis", "Strong", "Strikethrough", ({ content }) => partsOf(content, to)),
      Match.orElse(() => [{ text: " " }])
    )
  )

// The end of a sentence, but not of "e.g.".
const sentenceEnd = /(?<!\b(?:e\.g|i\.e|vs|etc))[.!?](?=\s|$)/

/** What a text says first, up to the end of its first sentence. */
export const firstSentence = (document: Markdown.Document): Sentence => {
  const first = Array.findFirst(document.blocks, (block) => Predicate.isTagged(block, "Paragraph"))
  const said: Array<Sentence[number]> = []
  for (const part of Option.match(first, {
    onNone: () => [],
    onSome: (block) => partsOf(block.content, Option.none())
  })) {
    const text = String.replaceAll(part.text, /\s+/g, " ")
    const at = part.code === true ? Option.none() : String.search(text, sentenceEnd)
    if (Option.isSome(at)) {
      said.push({ ...part, text: String.slice(text, 0, at.value + 1) })
      return said
    }
    said.push({ ...part, text })
  }
  // A paragraph that leads into a list ends in a colon.
  return Option.match(Array.last(said), {
    onNone: () => said,
    onSome: (last) => [...said.slice(0, -1), { ...last, text: String.replace(last.text, /:$/, ".") }]
  })
}

/** All of a text's first paragraph as a sentence. */
export const firstParagraph = (document: Markdown.Document): Sentence =>
  Option.match(
    Array.findFirst(document.blocks, (block) => Predicate.isTagged(block, "Paragraph")),
    {
      onNone: () => [],
      onSome: ({ content }) =>
        Array.map(partsOf(content, Option.none()), (part) => ({
          ...part,
          text: String.replaceAll(part.text, /\s+/g, " ")
        }))
    }
  )

const longest = 150

const lengthOf = (sentence: Sentence) => Array.reduce(sentence, 0, (sum, { text }) => sum + text.length)

/** Of a long sentence, what comes before its colon, or else before the last comma that keeps it short. */
export const brief = (sentence: Sentence): Sentence => {
  if (lengthOf(sentence) <= longest) {
    return sentence
  }
  // A sign in code, as in `protocol: "http"`, ends nothing.
  const text = Array.join(
    Array.map(sentence, ({ code, text: each }) => (code === true ? String.repeat("x", each.length) : each)),
    ""
  )
  const near = String.slice(text, 0, longest + 1)
  const colon = Option.filter(String.search(near, /[:;]\s/), (at) => at > 30)
  const stop = Option.getOrElse(
    Option.firstSomeOf([
      colon,
      Option.filter(String.lastIndexOf(near, ", "), (at) => at > 60),
      String.lastIndexOf(near, " ")
    ]),
    () => longest
  )
  // A bracket that would stay open is left out from its start.
  const open = Option.filter(
    String.lastIndexOf(String.slice(text, 0, stop), " ("),
    (at) => at > 30 && !String.includes(String.slice(text, at, stop), ")")
  )
  const end = Option.getOrElse(open, () => stop)
  const kept: Array<Sentence[number]> = []
  let start = 0
  for (const part of sentence) {
    if (start < end) {
      kept.push({ ...part, text: String.slice(part.text, 0, end - start) })
    }
    start += part.text.length
  }
  return [...kept, { text: Option.isSome(open) || Option.isSome(colon) ? "." : "\u{2026}" }]
}

/** The code blocks of a document, with their languages. */
export const fencesOf = (
  blocks: ReadonlyArray<Markdown.Block>
): ReadonlyArray<{ readonly language: string; readonly code: string }> =>
  Array.flatMap(blocks, (block) =>
    Match.value(block).pipe(
      Match.withReturnType<ReadonlyArray<{ readonly language: string; readonly code: string }>>(),
      Match.tag("CodeBlock", ({ language, value }) => [
        { language: Option.getOrElse(language, () => ""), code: value }
      ]),
      Match.tag("Blockquote", (quote) => fencesOf(quote.blocks)),
      Match.tag("List", ({ items }) => Array.flatMap(items, (item) => fencesOf(item.blocks))),
      Match.orElse(() => [])
    )
  )
