/** What words are written in, on what they are written on: each number is the contrast that it has itself. */
import { Array, Option, pipe, String } from "effect"
import type { Html } from "effect/ui/html"
import { type Color, colorOf, contrast, type Ground, hexOf, inks, papers } from "./stylesheet.ts"

const called = (token: string): string => String.capitalize(String.replace(token, "--", ""))

const inkWords: Readonly<Record<(typeof inks)[number], string>> = {
  "--ink": "What the page says",
  "--soft": "What it says beside that",
  "--wrong": "What stops someone",
  "--good": "What went well"
}
const paperWords: Readonly<Record<(typeof papers)[number], string>> = {
  "--paper": "The page",
  "--raised": "What lies on it, and fields",
  "--ground": "Under code and files",
  "--groove": "What something slides in"
}

const colorsOn = (ground: Ground, tokens: ReadonlyArray<string>) =>
  Array.getSomes(
    Array.map(tokens, (token) =>
      Option.map(colorOf(token, ground), (color): readonly [string, Color] => [token, color])
    )
  )

const grounds = [
  { ground: "light", title: "Paper, when it is light", scope: { "data-scheme": "light" } },
  { ground: "dark", title: "Paper, when it is dark", scope: { "data-scheme": "dark" } },
  { ground: "canvas", title: "The canvas, on every page", scope: {} }
] as const

const Matrix = <M>(h: Html.H<M>, { ground, scope, title }: (typeof grounds)[number]) =>
  h.figure
    .key(ground)
    .class("matrix", ground === "canvas" && "canvas-scope")
    .attrs(scope)
    .children(
      h.figcaption(title),
      h.table.children(
        h.thead.children(
          h.tr.children(
            h.td,
            Array.map(papers, (paper) =>
              h.th.key(paper).attrs({ scope: "col", title: paperWords[paper] }).children(called(paper))
            )
          )
        ),
        h.tbody.children(
          Array.map(inks, (ink) =>
            h.tr.key(ink).children(
              h.th.attrs({ scope: "row", title: inkWords[ink] }).children(called(ink)),
              Array.map(
                pipe(
                  Option.toArray(colorOf(ink, ground)),
                  Array.flatMap((color) =>
                    Array.map(colorsOn(ground, papers), ([paper, under]) => ({ paper, under, color }))
                  )
                ),
                ({ color, paper, under }) =>
                  h.td
                    .key(paper)
                    .attr("data-tip", `${hexOf(color)} on ${hexOf(under)}`)
                    .style({ color: `var(${ink})`, background: `var(${paper})` })
                    .children(contrast(color, under).toFixed(1))
              )
            )
          )
        )
      )
    )

export const Colors = <M>(h: Html.H<M>) =>
  h.div.class("matrices").children(Array.map(grounds, (each) => Matrix(h, each)))
