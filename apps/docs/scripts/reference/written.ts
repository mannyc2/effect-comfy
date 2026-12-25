/** Types as a page shows them: the source's own text, laid out again, with every name in it leading somewhere. */
import { Array, Effect, Option, pipe, Predicate, Schema, String } from "effect"
import { format } from "oxfmt"
import type { Node } from "typescript/unstable/ast"
import {
  isCallSignatureDeclaration,
  isIdentifier,
  isPropertyAccessExpression,
  isPropertySignatureDeclaration,
  isQualifiedName,
  isTypeLiteralNode
} from "typescript/unstable/ast/is"
import type { Code, Line, Token } from "../../src/data/Doc.ts"
import { linesOf } from "../../src/engine/tokens.ts"
import { Names } from "./names.ts"

/** Part of a type: a node of the source as it is written there, or text of our own, which can lead somewhere. */
export type Part = string | Node | { readonly text: string; readonly to: string }

interface Piece {
  readonly text: string
  /** The nodes whose name this can be, the outermost first, or where it leads. */
  readonly of?: ReadonlyArray<Node> | string
}

/** Stands for what a type leaves out, as a name that the formatter takes. */
export const omitted = "$omitted"

/** The formatter refused a type. */
export class FormatError extends Schema.TaggedError<FormatError, { readonly brand: unique symbol }>()("FormatError", {
  text: Schema.String,
  problems: Schema.Array(Schema.String)
}) {}

const withoutComments = (text: string) =>
  String.replaceAll(String.replaceAll(text, /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ""), /\s+/g, " ")

const childrenOf = (node: Node): ReadonlyArray<Node> => {
  const found: Array<Node> = []
  node.forEachChild((child) => {
    found.push(child)
  })
  return found
}

const chainOf = (node: Node): ReadonlyArray<Node> =>
  isQualifiedName(node)
    ? [...chainOf(node.left), node.right]
    : isPropertyAccessExpression(node)
      ? [...chainOf(node.expression), node.name]
      : [node]

// `Effect.Effect` says no more than `Effect`.
const nameOf = (texts: ReadonlyArray<string>): string =>
  texts.length === 2 && texts[0] === texts[1] ? (texts[0] ?? "") : Array.join(texts, ".")

/** Without the `| undefined` that the question mark says already. */
export const withoutUndefined = (pieces: ReadonlyArray<Piece>): ReadonlyArray<Piece> => {
  const text = Array.join(
    Array.map(pieces, (piece) => piece.text),
    ""
  )
  const kept = String.replace(text, /\s*\|\s*undefined\s*;?\s*$/, "").length
  let at = 0
  return Array.flatMap(pieces, (piece) => {
    const start = at
    at += piece.text.length
    return start >= kept ? [] : [{ ...piece, text: String.slice(piece.text, 0, kept - start) }]
  })
}

const piecesOf = (node: Node): ReadonlyArray<Piece> => {
  if (isIdentifier(node)) {
    return [{ text: node.text, of: [node] }]
  }
  const chain = chainOf(node)
  if (chain.length > 1 && Array.every(chain, (each) => isIdentifier(each))) {
    return [{ text: nameOf(Array.map(chain, (each) => each.getText())), of: chain }]
  }
  const text = node.getSourceFile().text
  if (isTypeLiteralNode(node)) {
    return [
      { text: "{ " },
      ...Array.flatMap(node.members, (member, index) => [
        ...(index === 0 ? [] : [{ text: "; " }]),
        ...Array.map(piecesOf(member), (piece) => ({ ...piece, text: String.replace(piece.text, /;$/, "") }))
      ]),
      { text: " }" }
    ]
  }
  const pieces: Array<Piece> = []
  let at = node.getStart()
  for (const child of childrenOf(node)) {
    const start = child.getStart()
    // A parser can give a node that isn't written.
    if (child.end > start) {
      pieces.push({ text: withoutComments(String.slice(text, at, start)) }, ...piecesOf(child))
      at = child.end
    }
  }
  pieces.push({ text: withoutComments(String.slice(text, at, node.end)) })
  if (!isPropertySignatureDeclaration(node) && !isCallSignatureDeclaration(node)) {
    return pieces
  }
  // Everything here is read-only, so that goes without saying.
  const shown = Array.map(pieces, (piece, index) =>
    index < 2 && piece.of === undefined ? { ...piece, text: String.replace(piece.text, /^readonly ?/, "") } : piece
  )
  return isPropertySignatureDeclaration(node) && node.postfixToken !== undefined ? withoutUndefined(shown) : shown
}

const composed = (parts: ReadonlyArray<Part>): ReadonlyArray<Piece> =>
  Array.flatMap(parts, (part) =>
    Predicate.isString(part) ? [{ text: part }] : "to" in part ? [{ text: part.text, of: part.to }] : piecesOf(part)
  )

// A name with what qualifies it, a string, or anything else.
const lexer = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/g

const namesIn = (text: string) =>
  Array.flatMap(Array.fromIterable(String.matchAll(text, lexer)), (found) =>
    found[1] === undefined ? [] : [{ text: found[1], at: found.index ?? 0 }]
  )

// Neighbors that lead to the same place are one name: `Socket.WebSocketConstructor`.
const joined = (line: Line): Line =>
  Array.reduce(line, Array.empty<Token>(), (done, token) => {
    const last = done.at(-1)
    return last !== undefined && last.to !== undefined && last.to === token.to
      ? [...done.slice(0, -1), { text: last.text + token.text, to: last.to }]
      : [...done, token]
  })

const tidy = (text: string) =>
  pipe(
    text,
    String.replaceAll(/ {2,}/g, " "),
    String.replaceAll(/([(<[]) /g, "$1"),
    String.replaceAll(/,? ([)\]])/g, "$1"),
    String.replaceAll(/([^=]),? >/g, "$1>"),
    (each) => String.trim(each),
    String.replace(/^\| /, "")
  )

/** TypeScript, laid out in lines of a width. */
export const lay = (text: string, width: number) =>
  Effect.flatMap(
    Effect.promise(() => format("type.ts", text, { printWidth: width, semi: false, trailingComma: "none" })),
    ({ code, errors }) =>
      Array.isReadonlyArrayEmpty(errors)
        ? Effect.succeed(String.trimEnd(code))
        : Effect.fail(new FormatError({ text, problems: Array.map(errors, ({ message }) => message) }))
  )

export const makeWriter = Effect.gen(function* () {
  const names = yield* Names

  // Of `InputSpec.cases.Combo.Type`, the first that is a name of its own. A module by itself isn't meant.
  const placeOf = Effect.fnUntraced(function* (nodes: ReadonlyArray<Node> | string) {
    if (Predicate.isString(nodes)) {
      return Option.some(nodes)
    }
    const places = yield* names.ofNodes(nodes.slice(0, 2))
    return Option.orElse(Array.head(Array.getSomes(places.slice(0, 1))), () => Array.head(Array.getSomes(places)))
  })

  const links = Effect.fnUntraced(function* (pieces: ReadonlyArray<Piece>) {
    let text = ""
    const named: Array<{ readonly at: number; readonly of: ReadonlyArray<Node> | string }> = []
    for (const piece of pieces) {
      if (piece.of !== undefined) {
        named.push({ at: text.length, of: piece.of })
      }
      text += piece.text
    }
    const places = new Map(
      yield* Effect.forEach(named, ({ at, of }) => Effect.map(placeOf(of), (place) => [at, place] as const), {
        concurrency: 16
      })
    )
    // By which name of the text it is, which stays the same however the text is laid out.
    return {
      text,
      to: Array.map(namesIn(text), ({ at, text: name }) => ({
        text: name,
        to: Option.flatten(Option.fromNullishOr(places.get(at)))
      }))
    }
  })

  const marked = Effect.fnUntraced(function* (
    text: string,
    to: ReadonlyArray<{ readonly text: string; readonly to: Option.Option<string> }>
  ) {
    const found = namesIn(text)
    if (found.length !== to.length) {
      return yield* new FormatError({ text, problems: [`${to.length} names became ${found.length}`] })
    }
    const marks = Array.flatMap(found, ({ at, text: word }, index) =>
      Option.match(
        Option.flatMap(Array.get(to, index), (name) => name.to),
        { onNone: () => [], onSome: (place) => [{ start: at, end: at + word.length, token: { to: place } }] }
      )
    )
    return Array.map(linesOf(text, marks), (line) =>
      Array.map(joined(line), (token) => ({ ...token, text: String.replace(token.text, omitted, "\u{2026}") }))
    )
  })

  return {
    /** On one line, for a place among words. */
    line: Effect.fnUntraced(function* (parts: ReadonlyArray<Part>) {
      const { text, to } = yield* links(composed(parts))
      return Array.flatten(yield* marked(tidy(text), to))
    }),
    /** As a declaration, over as many lines as it takes. `lead` is what makes it a statement and isn't shown. */
    block: Effect.fnUntraced(function* (
      parts: ReadonlyArray<Part>,
      options: { readonly lead: string; readonly width: number }
    ) {
      const { text, to } = yield* links(composed(parts))
      const laid = yield* lay(`${options.lead}${text}`, options.width + options.lead.length)
      const shown = String.slice(laid, options.lead.length)
      const code: Code = { source: String.replace(shown, omitted, "\u{2026}"), lines: yield* marked(shown, to) }
      return code
    })
  }
})
export type Writer = Effect.Success<typeof makeWriter>
