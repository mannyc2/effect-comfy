/**
 * Writes statements as the formatter of this site's code would: on one line
 * where they fit, else a value a line. What the page knows of each place stays
 * with it.
 */
import { Array, Option, String } from "effect"
import type { Mark } from "../engine/tokens.ts"
import { type Atom, type Entry, Layout, type Statement } from "./program.ts"
import { isPropertyName, keyCode } from "./text.ts"

/** Some code, and what is known of the places in it. */
export interface Piece {
  readonly text: string
  readonly marks: ReadonlyArray<Mark>
}

export const plain = (text: string): Piece => ({ text, marks: [] })

export const concat = (pieces: ReadonlyArray<Piece>): Piece => {
  const marks: Array<Mark> = []
  let text = ""
  for (const piece of pieces) {
    for (const { end, start, token } of piece.marks) {
      marks.push({ start: start + text.length, end: end + text.length, token })
    }
    text += piece.text
  }
  return { text, marks }
}

export const joined = (pieces: ReadonlyArray<Piece>, between: string): Piece =>
  concat(Array.intersperse(pieces, plain(between)))

const marked = (text: string, token: Mark["token"]): Piece => ({ text, marks: [{ start: 0, end: text.length, token }] })

const wide =
  /[\p{Emoji_Presentation}\u{1100}-\u{115F}\u{2E80}-\u{303E}\u{3041}-\u{A4CF}\u{A960}-\u{A97F}\u{AC00}-\u{D7A3}\u{F900}-\u{FAFF}\u{FE30}-\u{FE6F}\u{FF00}-\u{FF60}\u{FFE0}-\u{FFE6}\u{1F200}-\u{1F2FF}\u{20000}-\u{3FFFD}]/u
const combining = /[\p{Mn}\p{Me}]/u

const widthOf = (text: string): number =>
  Array.reduce(Array.fromIterable(text), 0, (sum, char) =>
    combining.test(char) ? sum : sum + (wide.test(char) ? 2 : 1)
  )

const spaces = (count: number) => String.repeat(" ", count)
const isAtom = Layout.$is("Atom")
const isList = Layout.$is("List")
const isEntries = Layout.$is("Entries")

const atomPiece = ({ about, text }: Atom) => marked(text, about)

/** `{ width }`: the value is a name that is called what the input is. */
const isShort = ({ name, value }: Entry) =>
  isAtom(value) && value.kind === "name" && value.text === name && isPropertyName(name)

const keyPiece = ({ input, name }: Entry): Piece =>
  input === undefined ? plain(keyCode(name)) : marked(keyCode(name), { input })

const flat = (layout: Layout): Piece =>
  Layout.$match(layout, {
    Atom: (atom) => atomPiece(atom),
    List: ({ items }) =>
      concat([
        plain("["),
        joined(
          Array.map(items, (item) => flat(item)),
          ", "
        ),
        plain("]")
      ]),
    Entries: ({ entries }) =>
      entries.length === 0
        ? plain("{}")
        : concat([
            plain("{ "),
            joined(
              Array.map(entries, (entry) => flatEntry(entry)),
              ", "
            ),
            plain(" }")
          ])
  })

const flatEntry = (entry: Entry): Piece =>
  isShort(entry) ? flat(entry.value) : concat([keyPiece(entry), plain(": "), flat(entry.value)])

const isWhole = (layout: Layout): boolean =>
  Layout.$match(layout, {
    Atom: () => true,
    List: ({ items }) => items.length === 0,
    Entries: ({ entries }) => entries.length === 0
  })

/** Several objects or lists of more than one thing each go under each other, also where they fit. */
const isAlwaysBroken = (layout: Layout): boolean =>
  Layout.$match(layout, {
    Atom: () => false,
    List: ({ items }) =>
      (items.length > 1 &&
        (Array.every(items, (item) => isList(item) && item.items.length > 1) ||
          Array.every(items, (item) => isEntries(item) && item.entries.length > 1))) ||
      Array.some(items, (item) => isAlwaysBroken(item)),
    Entries: ({ entries }) => Array.some(entries, ({ value }) => isAlwaysBroken(value))
  })

interface Standing {
  readonly width: number
  readonly column: number
  readonly indent: number
  /** What follows on its last line, such as a comma. */
  readonly after: number
}

const render = (layout: Layout, { after, column, indent, width }: Standing): Piece => {
  const line = flat(layout)
  return isWhole(layout) || (!isAlwaysBroken(layout) && column + widthOf(line.text) + after <= width)
    ? line
    : broken(layout, indent, width)
}

const lineEach = (open: string, lines: ReadonlyArray<Piece>, close: string, indent: number): Piece =>
  concat([
    plain(`${open}\n${spaces(indent + 2)}`),
    joined(lines, `,\n${spaces(indent + 2)}`),
    plain(`\n${spaces(indent)}${close}`)
  ])

const broken = (layout: Layout, indent: number, width: number): Piece => {
  const standing = (index: number, count: number): Standing => ({
    width,
    column: indent + 2,
    indent: indent + 2,
    after: index < count - 1 ? 1 : 0
  })
  return Layout.$match(layout, {
    Atom: (atom) => atomPiece(atom),
    List: ({ items }) =>
      lineEach(
        "[",
        items.length > 1 && Array.every(items, (item) => isAtom(item) && item.kind === "number")
          ? [filled(items, indent + 2, width)]
          : Array.map(items, (item, index) => render(item, standing(index, items.length))),
        "]",
        indent
      ),
    Entries: ({ entries }) =>
      lineEach(
        "{",
        Array.map(entries, (entry, index) => renderEntry(entry, standing(index, entries.length))),
        "}",
        indent
      )
  })
}

/** As many numbers on a line as fit. */
const filled = (items: ReadonlyArray<Layout>, indent: number, width: number): Piece => {
  const pieces: Array<Piece> = []
  let column = indent
  for (const [index, item] of items.entries()) {
    const piece = concat([flat(item), plain(index < items.length - 1 ? "," : "")])
    const size = widthOf(piece.text)
    if (index > 0) {
      const fits = column + 1 + size <= width
      pieces.push(plain(fits ? " " : `\n${spaces(indent)}`))
      column = fits ? column + 1 : indent
    }
    pieces.push(piece)
    column += size
  }
  return concat(pieces)
}

const renderEntry = (entry: Entry, { after, indent, width }: Standing): Piece => {
  if (isShort(entry)) {
    return flatEntry(entry)
  }
  const { value } = entry
  const key = keyPiece(entry)
  const start = indent + widthOf(key.text) + 2
  if (!isWhole(value) && start < width) {
    return concat([key, plain(": "), render(value, { width, column: start, indent, after })])
  }
  const line = flat(value)
  // The formatter puts what is too long on a line of its own, but for a short name or a number that is no help.
  const stays =
    widthOf(key.text) < 5 ||
    (isAtom(value) && (value.kind === "boolean" || (value.kind === "number" && !String.startsWith(value.text, "-"))))
  return start + widthOf(line.text) + after <= width || stays
    ? concat([key, plain(": "), line])
    : concat([
        key,
        plain(`:\n${spaces(indent + 2)}`),
        render(value, { width, column: indent + 2, indent: indent + 2, after })
      ])
}

export interface Page {
  readonly width: number
  /** How far the statement stands in. */
  readonly indent: number
}

/** `start(arguments)`, where the last argument can begin on the line of the call. */
export const callCode = (
  start: { readonly piece: Piece; readonly column: number; readonly indent: number },
  args: ReadonlyArray<Layout>,
  width: number
): Piece => {
  const { column, indent, piece } = start
  const line = concat([
    plain("("),
    joined(
      Array.map(args, (arg) => flat(arg)),
      ", "
    ),
    plain(")")
  ])
  if (args.length === 0 || (!Array.some(args, isAlwaysBroken) && column + widthOf(line.text) <= width)) {
    return concat([piece, line])
  }
  const leading = Array.dropRight(args, 1)
  const last = Array.last(args)
  const before = concat([plain("("), ...Array.flatMap(leading, (arg) => [flat(arg), plain(", ")])])
  // An object that comes last begins beside what is before it, if that is only the name of a class.
  if (
    Option.isSome(last) &&
    isEntries(last.value) &&
    last.value.entries.length > 0 &&
    Array.every(leading, isAtom) &&
    column + widthOf(before.text) + 1 <= width
  ) {
    return concat([piece, before, broken(last.value, indent, width), plain(")")])
  }
  return concat([
    piece,
    lineEach(
      "(",
      Array.map(args, (arg, index) =>
        render(arg, {
          width,
          column: indent + 2,
          indent: indent + 2,
          after: index < args.length - 1 ? 1 : 0
        })
      ),
      ")",
      indent
    )
  ])
}

const headOf = ({ isPicked, member, names, object }: Statement, hasArguments: boolean, { indent, width }: Page) => {
  const binding = joined(
    Array.map(names, (name) => atomPiece(name)),
    ", "
  )
  const declared = concat([
    plain(`${spaces(indent)}const ${isPicked ? "[" : ""}`),
    binding,
    plain(`${isPicked ? "]" : ""} =`)
  ])
  const line = concat([declared, plain(` ${object}${member}`)])
  const column = widthOf(line.text)
  if (column + (hasArguments ? 1 : 2) <= width) {
    return { piece: line, column, indent }
  }
  if (hasArguments && String.startsWith(member, "[")) {
    const name = `${spaces(indent + 2)}${String.slice(member, 1, -1)}\n${spaces(indent)}]`
    return { piece: concat([declared, plain(` ${object}[\n${name}`)]), column: indent + 1, indent }
  }
  const moved = `${spaces(indent + 2)}${object}${member}`
  return { piece: concat([declared, plain(`\n${moved}`)]), column: widthOf(moved), indent: indent + 2 }
}

/** One node. */
export const statementCode = (statement: Statement, page: Page): Piece => {
  const { className, comment, inputs, title } = statement
  const args: ReadonlyArray<Layout> = [
    ...Option.toArray(className),
    ...(inputs.length > 0 || Option.isSome(title) ? [Layout.Entries({ entries: inputs })] : []),
    ...Option.toArray(title)
  ]
  return concat([
    ...Array.map(comment, (line) => plain(`${spaces(page.indent)}${line}\n`)),
    callCode(headOf(statement, args.length > 0, page), args, page.width)
  ])
}
