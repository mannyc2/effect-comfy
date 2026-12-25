/**
 * What the compiler says of a name, made short enough to read beside the code:
 * without what the name shows already, and with the inside of large types left
 * out from the depth on where it gets too long.
 */
import { Array, Number, Option, pipe, Predicate, String } from "effect"

const width = 64
const most = { lines: 12, length: 420 }

interface Group {
  readonly open: string
  readonly close: string
  /** What is between the separators. */
  readonly parts: ReadonlyArray<ReadonlyArray<Piece>>
}
type Piece = string | Group
const isGroup = (piece: Piece | undefined): piece is Group => piece !== undefined && !Predicate.isString(piece)

const closing: Readonly<Record<string, string>> = { "{": "}", "(": ")", "[": "]", "<": ">" }

/** Reads a type as text with groups in it: `Effect<`, what is inside, and `>`. */
const read = (text: string): ReadonlyArray<Piece> => {
  let at = 0
  const until = (close: string): ReadonlyArray<ReadonlyArray<Piece>> => {
    const parts: Array<Array<Piece>> = [[]]
    let run = ""
    const end = () => {
      const part = parts.at(-1)
      if (String.trim(run) !== "") {
        part?.push(part.length === 0 ? String.trimStart(run) : run)
      }
      run = ""
    }
    while (at < text.length) {
      const char = String.slice(text, at, at + 1)
      if (char === '"') {
        const past = Option.match(String.indexOf(text, '"', at + 1), {
          onNone: () => text.length,
          onSome: (stop) => stop + 1
        })
        run += String.slice(text, at, past)
        at = past
      } else if (String.slice(text, at, at + 2) === "=>") {
        run += "=>"
        at += 2
      } else if (char === close) {
        at++
        break
      } else if (closing[char] !== undefined) {
        end()
        at++
        parts.at(-1)?.push({ open: char, close: closing[char], parts: until(closing[char]) })
      } else if (close !== "" && (char === "," || char === ";")) {
        end()
        parts.push([])
        at++
      } else {
        run += char
        at++
      }
    }
    end()
    return Array.filter(parts, (part) => part.length > 0)
  }
  return until("").flat()
}

const flat = (pieces: ReadonlyArray<Piece>): string =>
  String.trim(
    Array.join(
      Array.map(pieces, (piece) => (Predicate.isString(piece) ? piece : flatGroup(piece))),
      ""
    )
  )

const flatGroup = ({ close, open, parts }: Group): string => {
  const inside = Array.join(
    Array.map(parts, (part) => flat(part)),
    open === "{" ? "; " : ", "
  )
  return open === "{" && inside !== "" ? `{ ${inside} }` : `${open}${inside}${close}`
}

/** What an object is, of the alternatives that it is one of. */
const tagOf = ({ parts }: Group): Option.Option<string> =>
  Array.findFirst(
    Array.map(parts, (part) => flat(part)),
    (part) => String.startsWith(part, "_tag: ")
  )

/** An input that can be left out is undefined then, which its question mark says already. */
const optional = (pieces: ReadonlyArray<Piece>): ReadonlyArray<Piece> => {
  const [first] = pieces
  const last = pieces.at(-1)
  const inside = Array.map(pieces, (piece): Piece =>
    Predicate.isString(piece) ? piece : { ...piece, parts: Array.map(piece.parts, (part) => optional(part)) }
  )
  return Predicate.isString(first) && /^[\w$]+\?: ?/.test(first) && Predicate.isString(last)
    ? [...Array.dropRight(inside, 1), String.replace(last, / \| undefined$/, "")]
    : inside
}

/** Leaves out what is inside of objects from a depth on. */
const pruned = (pieces: ReadonlyArray<Piece>, depth: number): ReadonlyArray<Piece> =>
  Array.map(pieces, (piece): Piece => {
    if (Predicate.isString(piece)) {
      return piece
    }
    if (depth <= 0 && (piece.open === "{" || flatGroup(piece).length > 40)) {
      return piece.open === "{"
        ? Option.match(tagOf(piece), { onNone: () => "{ … }", onSome: (tag) => `{ ${tag}; … }` })
        : `${piece.open}…${piece.close}`
    }
    return { ...piece, parts: Array.map(piece.parts, (part) => pruned(part, depth - 1)) }
  })

/** On one line if there is room, else what is in its groups on lines of their own. */
const printed = (pieces: ReadonlyArray<Piece>, indent: number): string => {
  const whole = flat(pieces)
  if (whole.length + indent * 2 <= width) {
    return whole
  }
  const pad = String.repeat("  ", indent)
  const text = Array.join(
    Array.map(pieces, (piece) => {
      if (Predicate.isString(piece)) {
        return piece
      }
      const one = flatGroup(piece)
      return one.length < 28
        ? one
        : `${piece.open}\n${Array.join(
            Array.map(piece.parts, (part) => `${pad}  ${printed(part, indent + 1)}`),
            piece.open === "{" ? "\n" : ",\n"
          )}\n${pad}${piece.close}`
    }),
    ""
  )
  const longest = Number.max(0, Math.max(...Array.map(String.split(text, "\n"), (line) => line.length)))
  // A long row of alternatives has each on its own line.
  return longest > width + 8 ? String.replaceAll(text, / \| (?=[^|]*)/g, `\n${pad}  | `) : text
}

/** The first of many texts that something can be. */
const fewer = (text: string): string =>
  // oxlint-disable-next-line effecttsgo/prefer-effect-string -- Effect's takes no function for what comes in its place
  text.replaceAll(/(?:"[^"]*" \| ){8,}"[^"]*"(?: \| … (\d+) more)?/g, (all, left: string | undefined) => {
    const each = Array.filter(String.split(all, " | "), (one) => String.startsWith(one, '"'))
    return `${Array.join(Array.take(each, 5), " | ")} | … ${each.length - 5 + globalThis.Number(left ?? 0)} more`
  })

/** What is wrong, in the compiler's words, without all the texts that something could have been. */
export const problemTold = (text: string): string => fewer(String.replaceAll(text, /\breadonly /g, ""))

/** Parts of the text that say nothing to someone who sees the name. */
const cleaned = (type: string): string =>
  pipe(
    type,
    String.replaceAll(/\s*\n\s*/g, " "),
    String.replace(/^\((?:alias|property|method|parameter|local var|getter|accessor)\) /, ""),
    String.replaceAll(
      /"(?:\.\.\/)+node_modules\/effect-comfy\/src\/([^"]+?)(?:\/index)?(?:\.ts)?"/g,
      '"effect-comfy/$1"'
    ),
    String.replaceAll(/\breadonly /g, ""),
    String.replaceAll(/import\("[^"]*"\)\./g, ""),
    String.replaceAll(/(?:, never){1,2}>/g, ">"),
    String.replaceAll(/\(?string & Brand<"(\w+)">\)?/g, "$1"),
    String.replaceAll("Uint8Array<ArrayBufferLike>", "Uint8Array"),
    // What the compiler left out itself.
    String.replaceAll(/\.\.\. (\d+) more \.\.\./g, "… $1 more"),
    String.replaceAll(/(?<=[<({[])\.\.\.(?=[>)}\]])/g, "…")
  )

/** A function by what it takes and gives. What it was called with is in the code already. */
const withoutGiven = (pieces: ReadonlyArray<Piece>): ReadonlyArray<Piece> => {
  const [name, given, taken] = pieces
  const isCall =
    Predicate.isString(name) && isGroup(given) && given.open === "<" && isGroup(taken) && taken.open === "("
  return isCall ? Array.remove(pieces, 1) : pieces
}

/** None of what joins other calls: a pipe has the types of all that is in it. */
export const told = (type: string): Option.Option<string> =>
  /(?:\.pipe<|^const pipe: |^\(method\) gen<|^const gen: )/.test(type) ? Option.none() : Option.some(shown(type))

const shown = (type: string): string => {
  const pieces = optional(withoutGiven(read(fewer(cleaned(type)))))
  const tries = Array.map(Array.make(4, 3, 2, 1, 0), (depth) => printed(pruned(pieces, depth), 0))
  const fits = (text: string) => text.length <= most.length && String.split(text, "\n").length <= most.lines
  const best = Option.getOrElse(
    Array.findFirst(tries, (text) => fits(text)),
    () => Array.lastNonEmpty(tries)
  )
  return best.length > most.length ? `${String.takeLeft(best, most.length)}…` : best
}
