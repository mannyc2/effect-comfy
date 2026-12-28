/** A guide's text, cut into its steps. A step begins at a heading of the second level. */
import { Array, Effect, Match, Option, Predicate, Schema, String } from "effect"
import { type Markdown, MarkdownParser } from "effect/ui/html"
import { Section, type Trouble } from "../../src/guides/Guide.ts"
import { textOf } from "../../src/ui/Prose.ts"

const Frontmatter = Schema.Struct({
  title: Schema.String,
  summary: Schema.String,
  section: Section,
  /** The guides to go on with, by their ids. */
  next: Schema.String,
  /** What readers look for that the guide is about and doesn't call so: `resume, overnight`. */
  search: Schema.optionalKey(Schema.String),
  /** What ComfyUI, Node or a browser tells someone who needs the guide. It counts less than a name does. */
  messages: Schema.optionalKey(Schema.String)
})

/** What the text can have beside it, besides code. */
export const islands = {
  /** The program that the guide has under this name. */
  Program: Schema.Struct({ file: Schema.String }),
  /** What that program leaves behind. */
  Result: Schema.Struct({ file: Schema.String }),
  Figure: Schema.Struct({ name: Schema.String })
}

/** A guide that can't be made into a page, and why. */
export class WrongGuide extends Schema.TaggedError<WrongGuide, { readonly brand: unique symbol }>()("WrongGuide", {
  id: Schema.String,
  problem: Schema.String
}) {
  override get message() {
    return `guides/${this.id}.md: ${this.problem}`
  }
}

export interface Part {
  readonly title: string
  readonly blocks: ReadonlyArray<Markdown.Block>
}

export interface Text extends Pick<typeof Frontmatter.Type, "title" | "summary" | "section"> {
  readonly next: ReadonlyArray<string>
  readonly search: string
  readonly messages: string
  readonly intro: ReadonlyArray<Markdown.Block>
  readonly parts: ReadonlyArray<Part>
}

const paragraph = (content: ReadonlyArray<Markdown.Inline>): Markdown.Document => ({
  blocks: [{ _tag: "Paragraph", content }]
})

/** Inlines without what the first or the last of them has too much. */
const trimmed = (inlines: ReadonlyArray<Markdown.Inline>, end: "first" | "last", what: RegExp) =>
  Array.map(inlines, (each, index) =>
    Predicate.isTagged(each, "Text") && index === (end === "first" ? 0 : inlines.length - 1)
      ? { ...each, value: String.replace(each.value, what, "") }
      : each
  )

/** What a list says of troubles, if each of its items begins with one: `- **It is slow.** Then …`. */
const troublesOf = (block: Markdown.Block): Option.Option<ReadonlyArray<Trouble>> =>
  Predicate.isTagged(block, "List")
    ? Option.all(
        Array.map(block.items, ({ blocks }) => {
          const [first, ...rest] = blocks
          const [lead, ...words] = Predicate.isTagged(first, "Paragraph") ? first.content : []
          return Predicate.isTagged(lead, "Strong")
            ? Option.some({
                problem: paragraph(trimmed(lead.content, "last", /\.$/)),
                words: { blocks: [...paragraph(trimmed(words, "first", /^ /)).blocks, ...rest] }
              })
            : Option.none()
        })
      )
    : Option.none()

/** The troubles that a step has a list of, and the blocks that are left. */
export const withTroubles = (
  blocks: ReadonlyArray<Markdown.Block>
): { readonly troubles: ReadonlyArray<Trouble>; readonly blocks: ReadonlyArray<Markdown.Block> } => {
  const read = Array.map(blocks, (block) => ({ block, troubles: troublesOf(block) }))
  return {
    troubles: Array.flatMap(read, ({ troubles }) => Option.getOrElse(troubles, () => [])),
    blocks: Array.map(
      Array.filter(read, ({ troubles }) => Option.isNone(troubles)),
      ({ block }) => block
    )
  }
}

const isStart = (block: Markdown.Block): block is Markdown.Heading =>
  Predicate.isTagged(block, "Heading") && block.level === 2

export const readGuide = Effect.fnUntraced(function* (id: string, source: string) {
  const { document, frontmatter } = yield* Effect.try({
    try: () => MarkdownParser.parseMarkdownWithFrontmatter(source, { islands, frontmatter: Frontmatter }),
    catch: (error) => new WrongGuide({ id, problem: Predicate.isError(error) ? error.message : "it can't be read" })
  })
  const about = yield* Effect.fromOption(frontmatter).pipe(
    Effect.flatMap((fields) => Schema.decodeUnknownEffect(Frontmatter)(fields)),
    Effect.mapError(() => new WrongGuide({ id, problem: "it needs a title, a summary, a section and what comes next" }))
  )
  const [intro, rest] = Array.span(document.blocks, (block) => !isStart(block))
  const parts = Array.reduce(rest, Array.empty<Part>(), (all: ReadonlyArray<Part>, block) =>
    isStart(block)
      ? [...all, { title: textOf(block.content), blocks: [] }]
      : Option.match(Array.last(all), {
          onNone: () => all,
          onSome: (last) => [...Array.dropRight(all, 1), { ...last, blocks: [...last.blocks, block] }]
        })
  )
  const text: Text = {
    title: about.title,
    summary: about.summary,
    section: about.section,
    next: Array.filter(
      Array.map(String.split(about.next, ","), (each) => String.trim(each)),
      (each) => each !== ""
    ),
    search: about.search ?? "",
    messages: about.messages ?? "",
    intro,
    parts
  }
  return text
})

/** Every block of a text, those inside others among them. */
export const allBlocks = (blocks: ReadonlyArray<Markdown.Block>): ReadonlyArray<Markdown.Block> =>
  Array.flatMap(blocks, (block) => [
    block,
    ...Match.value(block).pipe(
      Match.tag("List", ({ items }) => Array.flatMap(items, ({ blocks: inside }) => allBlocks(inside))),
      Match.tag("Blockquote", "Island", ({ blocks: inside }) => allBlocks(inside)),
      Match.orElse((): ReadonlyArray<Markdown.Block> => [])
    )
  ])

const inlinesOf = (block: Markdown.Block): ReadonlyArray<Markdown.Inline> =>
  Match.value(block).pipe(
    Match.tag("Paragraph", "Heading", ({ content }) => content),
    Match.tag("Table", ({ bodyRows, headerRow }) =>
      Array.flatMap([headerRow, ...bodyRows], ({ cells }) => Array.flatMap(cells, ({ content }) => content))
    ),
    Match.orElse((): ReadonlyArray<Markdown.Inline> => [])
  )

/** Where all links in some blocks lead. */
export const linksIn = (blocks: ReadonlyArray<Markdown.Block>): ReadonlyArray<string> => {
  const inInlines = (inlines: ReadonlyArray<Markdown.Inline>): ReadonlyArray<string> =>
    Array.flatMap(inlines, (each) =>
      Predicate.isTagged(each, "Link") ? [each.url] : "content" in each ? inInlines(each.content) : []
    )
  return Array.flatMap(allBlocks(blocks), (block) => inInlines(inlinesOf(block)))
}

/** All that the blocks say, without their code blocks. */
export const proseOf = (blocks: ReadonlyArray<Markdown.Block>): string =>
  Array.join(
    Array.flatMap(allBlocks(blocks), (block) => Array.map(inlinesOf(block), (each) => textOf([each]))),
    " "
  )

const codeIn = (inlines: ReadonlyArray<Markdown.Inline>): ReadonlyArray<string> =>
  Array.flatMap(inlines, (each) =>
    Predicate.isTagged(each, "InlineCode") ? [each.value] : "content" in each ? codeIn(each.content) : []
  )

/** The pieces of code in the words, each once. */
export const inlineCode = (blocks: ReadonlyArray<Markdown.Block>): ReadonlyArray<string> =>
  Array.dedupe(Array.flatMap(allBlocks(blocks), (block) => codeIn(inlinesOf(block))))
