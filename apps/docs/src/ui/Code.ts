/** Highlighted code. A name that holds a node's output has the color of its wire. */
import { Array, String } from "effect"
import type { Html } from "effect/ui/html"
import type { Code, Line, Token } from "../data/Doc.ts"

/** A short name in quotes, such as a package's, stays in one piece when its line wraps. */
const isWhole = ({ kind, text }: Token): boolean =>
  kind === "s" && text.length <= 24 && String.includes(text, "-") && !String.includes(text, " ")

export const CodeToken = <M>(h: Html.H<M>, token: Token) => {
  const { error, kind, text, to, type, wire } = token
  return to !== undefined
    ? h.a.class("name", kind).attrs({ href: to, "data-type": type }).children(text)
    : kind === undefined && type === undefined && wire === undefined
      ? text
      : h.span
          .class(
            kind,
            wire !== undefined && "wired",
            error && "wrong",
            isWhole(token) && "whole",
            // What an example's test says that the line gives.
            kind === "c" && String.startsWith(text, "// =>") && "gives"
          )
          .attrs({ "data-wire": wire, "data-type": type })
          .children(text)
}

const indentOf = (line: Line): number => {
  const [first] = line
  return first === undefined ? 0 : first.text.length - String.trimStart(first.text).length
}

/** A line, whose rest goes under it, indented, when it wraps. */
export const lineOf = <M>(h: Html.H<M>, line: Line) => h.span.class("line").style({ "--indent": `${indentOf(line)}` })

export const hasTypes = (lines: ReadonlyArray<Line>): boolean =>
  Array.some(lines, (line) => Array.some(line, ({ type }) => type !== undefined))

/** Code on its own, with what the compiler says of it. */
export const CodeBlock = <M>(h: Html.H<M>, { errors = [], lines }: Code) =>
  h.pre
    .class("code")
    // Its names can be gone through with the arrow keys. Without a name of its own, all of it would be read for one.
    .attrs(hasTypes(lines) ? { tabindex: "0", role: "group", "aria-label": "Code" } : {})
    .children(
      h.code.children(
        Array.flatMap(lines, (line, index) => [
          lineOf(h, line).children(Array.map(line, (token) => CodeToken(h, token))),
          "\n",
          ...Array.map(
            Array.filter(errors, (error) => error.line === index),
            ({ text }) => h.span.class("problem").children(String.replace(text, /\n\s*/g, " "))
          )
        ])
      )
    )
