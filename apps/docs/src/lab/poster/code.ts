/** The code beside the picture, with what is picked now in it. */
import { Array, Data, Option, Record, String } from "effect"
import type { Line, Token } from "../../data/Doc.ts"
import { quoted } from "../../engine/shell.ts"
import type { Settings } from "../../export/Settings.ts"
import { jsonOf } from "../../value/json.ts"
import { type Field, fields, optionsOf } from "./choices.ts"

/** A line is made of words, and of places where there is something to pick. */
export type Piece = Data.TaggedEnum<{ Word: { readonly token: Token }; Pick: { readonly field: Field } }>
export const Piece = Data.taggedEnum<Piece>()
export type Pieces = ReadonlyArray<ReadonlyArray<Piece>>

/** What each is called in the library's options, and on the command line. */
const inTypeScript: Record.ReadonlyRecord<string, Field> = {
  layout: "arrangement",
  look: "look",
  theme: "colors",
  size: "size",
  backdrop: "ground"
}
const inShell: { readonly [K in Field]: string } = {
  arrangement: "layout",
  look: "look",
  colors: "theme",
  size: "size",
  ground: "backdrop"
}

const word = (token: Token): Piece => Piece.Word({ token })
const text = (each: string): Piece => word({ text: each })

export const typescript = (lines: ReadonlyArray<Line>, title: string): Pieces =>
  Array.map(lines, (line) => {
    const [, name] = line
    if (name?.text === "title") {
      return Array.map(line, (token) => word(token.kind === "s" ? { ...token, text: jsonOf(title) } : token))
    }
    return Option.match(Record.get(inTypeScript, name?.text ?? ""), {
      onNone: () => Array.map(line, (token) => word(token)),
      onSome: (field) => {
        // `Layout.tidy,`: what is after the last dot, up to the comma.
        const from =
          1 +
          Option.getOrElse(
            Array.findLastIndex(line, (token) => token.text === "."),
            () => line.length
          )
        const comma = Array.filter(line.slice(from), (token) => token.text === ",")
        return [
          ...Array.map(line.slice(0, from), (token) => word(token)),
          Piece.Pick({ field }),
          ...Array.map(comma, (token) => word(token))
        ]
      }
    })
  })

export const shell = (file: string): Pieces => [
  [text(`npx effect-comfy-cli draw ${quoted(file)} \\`)],
  ...Array.map(fields, (field, index) => [
    text(`  --${inShell[field]} `),
    Piece.Pick({ field }),
    ...(index < fields.length - 1 ? [text(" \\")] : [])
  ])
]

/** What is picked, as it is written after `Layout.` or on a command line. */
export const written = (settings: Settings, field: Field, isShell: boolean): string =>
  Option.match(
    Array.findFirst(optionsOf(field), ({ value }) => value === settings[field]),
    { onNone: () => "", onSome: ({ code }) => (isShell ? String.replace(code, "()", "") : code) }
  )

export const sourceOf = (pieces: Pieces, settings: Settings, isShell: boolean): string =>
  Array.join(
    Array.map(pieces, (line) =>
      Array.join(
        Array.map(line, (piece) =>
          Piece.$match(piece, {
            Word: ({ token }) => token.text,
            Pick: ({ field }) => written(settings, field, isShell)
          })
        ),
        ""
      )
    ),
    "\n"
  )
