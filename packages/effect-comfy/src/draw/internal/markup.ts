/**
 * What the Markdown of a note says: its blocks, and the words in them as runs
 * that are each set one way. Effect's own parser reads it. What that parser
 * would show as it is typed, such as the tags of HTML, is kept from it and read
 * here.
 */
import { Array, Equal, Match, Number, Option, Predicate, Record, Result, String } from "effect"
import type * as Markdown from "effect/ui/html/Markdown"
import * as MarkdownParser from "effect/ui/html/MarkdownParser"
import * as Fonts from "../Fonts.ts"
import type { Type } from "./pen.ts"

/** What the editor makes of Markdown in one look but not in the other, which has another parser. */
export interface Dialect {
  /** Whether it is GitHub's: an address is a link with nothing to mark it as one, and a task's box is not text. */
  readonly github: boolean
  /** Whether the words for a picture are in its place, on lines of their own, or nothing is. */
  readonly pictures: boolean
  /** Whether code in bold words is bold, and in a link part of it, or the same everywhere. */
  readonly blends: boolean
  /** The colors of a link and of code. */
  readonly link: string
  readonly code: string
}

/** How words are set, with the color of a line under them and of one through them. */
export interface Style {
  readonly type: Type
  readonly isCode: boolean
  readonly under: Option.Option<string>
  readonly through: Option.Option<string>
}

/** Words that are set one way. */
export interface Run {
  readonly text: string
  readonly style: Style
}

/** The text of a run that ends a line and has no words. */
export const lineBreak = "\n"

/** A note that has been read. */
export interface Document {
  readonly dialect: Dialect
  readonly blocks: ReadonlyArray<Markdown.Block>
  /** What was kept from the parser. In the text of the blocks, the number of each is in its place. */
  readonly kept: ReadonlyArray<string>
}

// More than a note shows: the longest of ComfyUI's templates has 5,478
// characters. The parser takes a tenth of a second for a word of this many, and
// four times as long for one twice as long.
const longest = 16_384

// Characters for private use, which mean nothing to the parser: the number of
// what was kept is between the first two, and the third parts characters that
// would mean something together.
const [opens, closes, parts] = ["\u{e000}", "\u{e001}", "\u{e002}"]
const marks = /[\u{e000}-\u{e002}]/gu
const numbered = /\u{e000}(\d+)\u{e001}/u

// A picture or a file in the text itself, as the target of a link or an image.
const embedded = /(?<=\]\(\s{0,9}<?)data:[^\s)>]*/giu

// An address with a scheme that the parser does not take.
const strange = "(?!https?:|mailto:|tel:)[a-z][a-z0-9+.-]*:"

const unread = new RegExp(
  Array.join(
    [
      // Comments and tags, but not after a backslash, which makes them text.
      "(?<!\\\\)<!--[^]*?(?:-->|$)",
      "(?<!\\\\)</?[a-z][a-z0-9-]*(?:\\s(?:[^<>\"']|\"[^\"]*\"|'[^']*')*)?/?>",
      // Such as `<lora:name:0.8>`.
      `(?<!\\\\)<${strange}[^\\s<>]*>`,
      `(?<=\\]\\(\\s{0,9}<?)${strange}[^\\s)>]*`
    ],
    "|"
  ),
  "giu"
)

// What only GitHub's dialect reads: an address that nothing marks as a link, and
// the box of a task.
const address = /(?<!\]\(\s{0,9}<?|<)(?:https?(?=:\/\/)|www(?=\.))/giu
const box = /(?<=^[\t >]*(?:[-*+]|\d{1,9}[.)])[\t ]+\[)(?=[ x]\])/gimu

/** Reads a note. */
export const read = (source: string, dialect: Dialect): Document => {
  const short = String.replace(String.slice(String.replace(source, embedded, "data:"), 0, longest), marks, "")
  const kept = Array.map(Array.fromIterable(String.matchAll(short, unread)), ([text]) => text)
  const rest = Array.map(String.split(short, unread), (part, index) =>
    index === 0 ? part : `${opens}${index - 1}${closes}${part}`
  )
  const readable = Array.join(rest, "")
  const text = dialect.github ? readable : String.replace(String.replace(readable, address, `$&${parts}`), box, parts)
  return {
    dialect,
    kept,
    // Quotes in quotes, thousands deep, are too much for its stack.
    blocks: Result.getOrElse(
      Result.try(() => MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document.blocks),
      () => [{ _tag: "Paragraph", content: [{ _tag: "Text", value: text }] }]
    )
  }
}

// Words, or what was kept from the parser.
interface Piece {
  readonly text: string
  readonly isKept: boolean
}

const piecesOf = (text: string, { kept }: Document): ReadonlyArray<Piece> =>
  // What is split at has a group, so every other part is a number.
  Array.map(String.split(String.replaceAll(text, parts, ""), numbered), (part, index) => {
    const isKept = index % 2 === 1
    const source = Option.flatMap(Number.parse(part), (at) => Array.get(kept, at))
    return { isKept, text: isKept ? Option.getOrElse(source, () => "") : part }
  })

/** Code as it was typed, since nothing in it is a tag. */
export const codeOf = (text: string, document: Document): string =>
  Array.join(
    Array.map(piecesOf(text, document), (piece) => piece.text),
    ""
  )

const headings = [1, 2, 3, 4, 5, 6] as const

// The level of the heading whose tag a paragraph begins with.
const levelOf = ({ content }: Markdown.Paragraph, document: Document): Option.Option<Markdown.HeadingLevel> => {
  const [first] = content
  const pieces = first !== undefined && Predicate.isTagged(first, "Text") ? piecesOf(first.value, document) : []
  const begins = Array.findFirst(pieces, ({ isKept, text }) => isKept || String.trim(text) !== "")
  return Option.flatMap(begins, ({ isKept, text }) =>
    Array.findFirst(headings, (level) => isKept && String.startsWith(String.toLowerCase(text), `<h${level}`))
  )
}

const hasWords = ({ isKept, text }: Piece): boolean =>
  isKept ? /^<(?:br|img)\b/iu.test(text) : String.trim(text) !== ""

/** The blocks that the editor has: a paragraph in the tags of a heading is one, and one of nothing but tags is none. */
export const shownOf = (blocks: ReadonlyArray<Markdown.Block>, document: Document): ReadonlyArray<Markdown.Block> =>
  Array.flatMap(blocks, (block): ReadonlyArray<Markdown.Block> => {
    if (!Predicate.isTagged(block, "Paragraph")) {
      return [block]
    }
    const { content } = block
    const isShown = Array.some(
      content,
      (inline) =>
        !Predicate.isTagged(inline, "Text") || Array.some(piecesOf(inline.value, document), (piece) => hasWords(piece))
    )
    return isShown
      ? [
          Option.match(levelOf(block, document), {
            onNone: () => block,
            onSome: (level) => ({ _tag: "Heading", level, content })
          })
        ]
      : []
  })

/** Whether a block is words and nothing else, not even a tag. */
export const isWords = (block: Markdown.Block): boolean =>
  Predicate.isTagged(block, "Paragraph") &&
  Array.every(block.content, (inline) => Predicate.isTagged(inline, "Text") && !numbered.test(inline.value))

type Setting = (style: Style) => Style

const set =
  (change: Partial<Type>): Setting =>
  (style) => ({ ...style, type: { ...style.type, ...change } })

const bold = set({ weight: 700 })
const italic = set({ italic: true })
const underlined: Setting = (style) => ({ ...style, under: Option.some(style.type.color) })
const struck: Setting = (style) => ({ ...style, through: Option.some(style.type.color) })

// The tags that begin and end a line of their own.
const block = /^<\/?(?:blockquote|center|details|div|h[1-6]|hr|li|ol|p|pre|section|summary|table|td|th|tr|ul)\b/iu

/**
 * The words of a paragraph. A tag holds until it is closed, wherever that is.
 * Of the tags with words between them, the editor knows a few and leaves out
 * the rest, as these do.
 */
export const runsOf = (content: ReadonlyArray<Markdown.Inline>, type: Type, document: Document): ReadonlyArray<Run> => {
  const { blends, code: codeColor, github, link: linkColor, pictures } = document.dialect
  const plain: Style = { type, isCode: false, under: Option.none(), through: Option.none() }
  const link: Setting = (style) => underlined(set({ color: linkColor })(style))
  const code: Setting = (style) => {
    const around = blends ? style : plain
    return { ...around, isCode: true, type: { ...around.type, family: Fonts.mono, color: codeColor } }
  }
  const known: Readonly<Record<string, Setting>> = {
    a: link,
    b: bold,
    code,
    del: struck,
    em: italic,
    i: italic,
    s: struck,
    strike: struck,
    strong: bold,
    u: underlined
  }
  const runs: Array<Run> = []
  let open: ReadonlyArray<readonly [name: string, setting: Setting]> = []
  // What comes next goes on a line of its own.
  let isApart = false

  const end = () => {
    runs.push({ text: lineBreak, style: plain })
    isApart = false
  }

  const put = (text: string, around: ReadonlyArray<Setting>) => {
    // Spaces that meet are one, in HTML, and between two blocks they are nothing.
    const spaced = String.replace(text, /[\t\n\f\r ]+/g, " ")
    if (isApart && String.trim(spaced) === "") {
      return
    }
    if (isApart && Array.isArrayNonEmpty(runs) && Array.lastNonEmpty(runs).text !== lineBreak) {
      end()
    }
    isApart = false
    const last = runs[runs.length - 1]
    const goesOn = last !== undefined && last.text !== lineBreak
    const settings = [...Array.map(open, ([, setting]) => setting), ...around]
    const style = Array.reduce(settings, plain, (to, setting) => setting(to))
    const rest = goesOn && String.endsWith(last.text, " ") ? String.replace(spaced, /^ /, "") : spaced
    if (goesOn && !style.isCode && Equal.equals(last.style, style)) {
      runs[runs.length - 1] = { text: last.text + rest, style }
    } else if (rest !== "") {
      runs.push({ text: rest, style })
    }
  }

  const picture = (alt: string, around: ReadonlyArray<Setting>) => {
    if (pictures) {
      isApart = true
      put(alt, around)
      isApart = true
    }
  }

  const tag = (source: string, around: ReadonlyArray<Setting>) => {
    const strangers = String.match(source, /^<([a-z][a-z0-9+.-]*:.*)>$/iu)
    if (Option.isSome(strangers)) {
      put(strangers.value[1] ?? "", github ? [...around, link] : around)
      return
    }
    const [, slash = "", typed = ""] = Option.getOrElse(String.match(source, /^<(\/?)([a-z][a-z0-9-]*)/iu), () => [])
    const name = String.toLowerCase(typed)
    if (name === "br") {
      end()
    } else if (name === "img") {
      const alt = String.match(source, /\salt\s*=\s*(?:"([^"]*)"|'([^']*)')/iu)
      picture(Option.match(alt, { onNone: () => "", onSome: ([, one, two]) => one ?? two ?? "" }), around)
    } else if (block.test(source)) {
      isApart = true
    } else if (slash === "") {
      open = Option.match(Record.get(known, name), {
        onNone: () => open,
        onSome: (setting) => [...open, [name, setting] as const]
      })
    } else {
      open = Option.match(
        Array.findLastIndex(open, ([each]) => each === name),
        { onNone: () => open, onSome: (at) => Array.remove(open, at) }
      )
    }
  }

  const add = (inlines: ReadonlyArray<Markdown.Inline>, around: ReadonlyArray<Setting>): void => {
    for (const inline of inlines) {
      Match.valueTags(inline, {
        Text: ({ value }) => {
          for (const { isKept, text } of piecesOf(value, document)) {
            if (isKept) {
              tag(text, around)
            } else if (text !== "") {
              put(text, around)
            }
          }
        },
        InlineCode: ({ value }) => put(codeOf(value, document), [...around, code]),
        HardBreak: () => end(),
        Emphasis: (part) => add(part.content, [...around, italic]),
        Strong: (part) => add(part.content, [...around, bold]),
        Strikethrough: (part) => add(part.content, [...around, struck]),
        // The editor's canvas has no link to an address that a browser would not open.
        Link: (part) => add(part.content, github || !numbered.test(part.url) ? [...around, link] : around),
        Image: ({ alt }) => picture(codeOf(alt, document), around)
      })
    }
  }
  add(content, [])
  return runs
}
