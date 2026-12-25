/** A declaration on one line, for a row among many others. */
import { Array, Option, String } from "effect"
import type { Code, Line } from "../../src/data/Doc.ts"
import { linesOf, type Mark } from "../../src/engine/tokens.ts"

/** Some of a declaration, and where its names are in that. */
interface Piece {
  readonly text: string
  readonly marks: ReadonlyArray<Mark>
}

const plain = (text: string): Piece => ({ text, marks: [] })
const rest = plain("\u{2026}")

const moved = ({ end, start, token }: Mark, by: number): Mark => ({ start: start + by, end: end + by, token })

const cut = ({ marks, text }: Piece, start: number, end: number = text.length): Piece => ({
  text: String.slice(text, start, end),
  marks: Array.flatMap(marks, (mark) => (mark.start < start || mark.end > end ? [] : [moved(mark, -start)]))
})

const joined = (pieces: ReadonlyArray<Piece>): Piece =>
  Array.reduce(pieces, plain(""), (all, { marks, text }) => ({
    text: all.text + text,
    marks: [...all.marks, ...Array.map(marks, (mark) => moved(mark, all.text.length))]
  }))

const written = ({ lines }: Code): Piece =>
  joined(
    Array.flatMap(lines, (line, index) => [
      plain(index === 0 ? "" : "\n"),
      ...Array.map(line, ({ text, to }) => ({
        text,
        marks: to === undefined ? [] : [{ start: 0, end: text.length, token: { to } }]
      }))
    ])
  )

/** What a pattern finds in a text, and where. */
const foundIn = (text: string, pattern: RegExp): ReadonlyArray<readonly [found: string, at: number]> =>
  Array.map(Array.fromIterable(String.matchAll(text, pattern)), ({ 0: found, index = 0 }) => [found, index])

/** Its lines after each other, without the spaces and the bars that are only there because a line begins. */
const unbroken = (piece: Piece): Piece => {
  let before = ""
  const lines: Array<Piece> = []
  for (const [line, at] of foundIn(piece.text, /[^\s].*/g)) {
    const isFirst = /(?:^|[<([{,:=]|=>)$/.test(before) && String.startsWith(line, "| ")
    const isClose = /[<([]$|^$/.test(before) || /^[)\]>]/.test(line)
    lines.push(plain(isClose ? "" : " "), cut(piece, at + (isFirst ? 2 : 0), at + line.length))
    before = line
  }
  return joined(lines)
}

/** Where the outermost braces are that take more than one line. */
const blocksIn = (text: string) => {
  const blocks: Array<readonly [open: number, close: number]> = []
  let depth = 0
  let open = 0
  for (const [brace, at] of foundIn(text, /[{}]/g)) {
    if (brace === "{") {
      open = depth === 0 ? at : open
      depth += 1
    } else {
      depth -= 1
      if (depth === 0 && String.includes(String.slice(text, open, at), "\n")) {
        blocks.push([open, at])
      }
    }
  }
  return blocks
}

/** What stands between two braces, each member from where its line begins. */
const membersOf = (inside: Piece): ReadonlyArray<Piece> => {
  const indent = Option.getOrElse(
    Option.map(String.match(inside.text, /^\n */), ([found]) => found),
    () => "\n"
  )
  const starts = Array.flatMap(foundIn(inside.text, /\n */g), ([found, at]) =>
    found === indent && !/^[)\]}>]/.test(String.slice(inside.text, at + found.length)) ? [at] : []
  )
  return Array.map(starts, (start, index) =>
    cut(
      inside,
      start,
      Option.getOrElse(Array.get(starts, index + 1), () => inside.text.length)
    )
  )
}

const isOwn = ({ token: { to } }: Mark): boolean => to !== undefined && String.startsWith(to, "/reference/")

/** With only those members of a long object that name something of the library: the others say little in a row. */
const folded = (piece: Piece): Piece => {
  const pieces: Array<Piece> = []
  let end = 0
  for (const [open, close] of blocksIn(piece.text)) {
    const members = membersOf(cut(piece, open + 1, close))
    const kept = Array.filter(
      Array.map(members, (member) => folded(member)),
      ({ marks }) => Array.some(marks, (mark) => isOwn(mark))
    )
    pieces.push(
      cut(piece, end, open + 1),
      plain(" "),
      ...Array.intersperse([...kept, ...(kept.length < members.length ? [rest] : [])], plain("; ")),
      plain(" ")
    )
    end = close
  }
  return unbroken(joined([...pieces, cut(piece, end)]))
}

/** Where a call signature says what it gives: after the first colon outside all brackets. */
const givesAt = (call: string): Option.Option<number> => {
  let depth = 0
  for (const [sign, at] of foundIn(call, /=>|[([{<)\]}>:]/g)) {
    if (sign === ":" && depth === 0) {
      return Option.some(at)
    }
    depth += sign === "=>" || sign === ":" ? 0 : /[([{<]/.test(sign) ? 1 : -1
  }
  return Option.none()
}

/** Of a function that can be called in several ways, the last, which has all arguments at once. */
const oneCall = (type: Piece): Piece => {
  const [block] = blocksIn(type.text)
  if (block === undefined || block[0] !== 0 || block[1] !== type.text.length - 1) {
    return type
  }
  const calls = Array.filter(membersOf(cut(type, 1, block[1])), ({ text }) => /^\s*[(<]/.test(text))
  return Option.getOrElse(
    Option.flatMap(Array.last(calls), (last) =>
      Option.map(givesAt(last.text), (at) => joined([cut(last, 0, at), plain(" =>"), cut(last, at + 1)]))
    ),
    () => type
  )
}

/** What a declaration says after its name. */
export const oneLine = (shape: Code): Line => {
  const all = written(shape)
  const named = Option.match(String.match(all.text, /^[\w$]+: /), {
    onNone: () => 0,
    onSome: ([found]) => found.length
  })
  const { marks, text } = folded(oneCall(cut(all, named)))
  return Array.flatten(linesOf(text, marks))
}
