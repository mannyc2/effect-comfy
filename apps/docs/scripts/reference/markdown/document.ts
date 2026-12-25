/** Writes a text of the reference as the Markdown that it was read from, with its names as links. */
import { Array, Match, Number, Option, pipe, String } from "effect"
import type { Markdown } from "effect/ui/html"

interface Options {
  /** The level of the heading that the text is under. */
  readonly under?: number
  /** Where a link leads in a text that is read outside the site. */
  readonly link: (url: string) => string
}

/** A fence that no line of the code ends. */
export const fenced = (language: string, code: string): string => {
  const longest = Array.reduce(Array.fromIterable(String.matchAll(code, /`+/g)), 2, (most, [run]) =>
    Number.max(most, run.length)
  )
  const fence = String.repeat("`", longest + 1)
  return `${fence}${language}\n${code}\n${fence}`
}

/** Code among words. */
export const quoted = (code: string): string => {
  const longest = Array.reduce(Array.fromIterable(String.matchAll(code, /`+/g)), 0, (most, [run]) =>
    Number.max(most, run.length)
  )
  const mark = String.repeat("`", longest + 1)
  const space = /^`|`$/.test(code) ? " " : ""
  return `${mark}${space}${code}${space}${mark}`
}

/** Text with a backslash before what Markdown would read as more than text. */
export const escaped = (text: string): string =>
  pipe(
    text,
    String.replaceAll(/[\\`*]/g, "\\$&"),
    String.replaceAll(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_"),
    String.replaceAll(/<(?=[a-z!/?])/gi, "\\<"),
    String.replaceAll(/\](?=[([])/g, "\\]"),
    // What begins a list, a heading or a quote.
    String.replaceAll(/^(\s*)([-+#>])(?=\s)/gm, "$1\\$2"),
    String.replaceAll(/^(\s*\d+)([.)])(?=\s)/gm, "$1\\$2")
  )

const address = (url: string, title: Option.Option<string>): string =>
  `${/[\s()]/.test(url) ? `<${url}>` : url}${Option.match(title, { onNone: () => "", onSome: (said) => ` "${said}"` })}`

const inlineText = (inline: Markdown.Inline, link: Options["link"]): string => {
  const within = (content: ReadonlyArray<Markdown.Inline>) =>
    Array.join(
      Array.map(content, (each) => inlineText(each, link)),
      ""
    )
  return Match.valueTags(inline, {
    Text: ({ value }) => escaped(value),
    InlineCode: ({ value }) => quoted(value),
    HardBreak: () => "\\\n",
    Emphasis: ({ content }) => `*${within(content)}*`,
    Strong: ({ content }) => `**${within(content)}**`,
    Strikethrough: ({ content }) => `~~${within(content)}~~`,
    Link: ({ content, title, url }) => `[${within(content)}](${address(link(url), title)})`,
    Image: ({ alt, title, url }) => `![${alt}](${address(link(url), title)})`
  })
}

/** Every line but the first further in, as what belongs to a list's item is. */
export const hanging = (text: string, width: number): string =>
  String.replaceAll(text, /\n(?=[^\n])/g, `\n${String.repeat(" ", width)}`)

const marks: Readonly<Record<Markdown.Alignment, string>> = {
  None: "---",
  Left: ":--",
  Center: ":-:",
  Right: "--:"
}

const blockText = (block: Markdown.Block, options: Options): string => {
  const { link, under = 0 } = options
  const words = (content: ReadonlyArray<Markdown.Inline>) =>
    Array.join(
      Array.map(content, (inline) => inlineText(inline, link)),
      ""
    )
  const row = ({ cells }: Markdown.TableRow) =>
    `| ${Array.join(
      Array.map(cells, ({ content }) => String.replaceAll(words(content), "|", "\\|")),
      " | "
    )} |`
  return Match.valueTags(block, {
    Heading: ({ content, level }) => `${String.repeat("#", Number.min(6, under + level))} ${words(content)}`,
    Paragraph: ({ content }) => words(content),
    CodeBlock: ({ language, value }) =>
      fenced(
        Option.getOrElse(language, () => ""),
        value
      ),
    List: ({ isOrdered, items, startNumber }) => {
      const start = Option.getOrElse(startNumber, () => 1)
      const isTight = Array.every(items, ({ blocks }) => blocks.length < 2)
      return Array.join(
        Array.map(items, ({ blocks, checked }, index) => {
          const mark = isOrdered ? `${start + index}. ` : "- "
          const box = Option.match(checked, { onNone: () => "", onSome: (isDone) => (isDone ? "[x] " : "[ ] ") })
          return `${mark}${box}${hanging(blocksText(blocks, options), mark.length)}`
        }),
        isTight ? "\n" : "\n\n"
      )
    },
    Blockquote: ({ blocks }) =>
      String.replaceAll(String.replaceAll(blocksText(blocks, options), /^/gm, "> "), /^> $/gm, ">"),
    ThematicBreak: () => "---",
    Table: ({ alignments, bodyRows, headerRow }) => {
      return Array.join(
        [
          row(headerRow),
          `| ${Array.join(
            Array.map(alignments, (alignment) => marks[alignment]),
            " | "
          )} |`,
          ...Array.map(bodyRows, (each) => row(each))
        ],
        "\n"
      )
    },
    Island: ({ blocks }) => blocksText(blocks, options)
  })
}

const blocksText = (blocks: ReadonlyArray<Markdown.Block>, options: Options): string =>
  Array.join(
    Array.filter(
      Array.map(blocks, (block) => blockText(block, options)),
      (text) => String.isNonEmpty(text)
    ),
    "\n\n"
  )

export const textOf = ({ blocks }: Markdown.Document, options: Options): string => blocksText(blocks, options)
