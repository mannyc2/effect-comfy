/** What a step of a guide shows: a program that runs, commands and what they print, or what came out in the end. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { Program } from "../program/Program.ts"
import { WebPage } from "../program/WebPage.ts"
import { Sample } from "../ui/Sample.ts"
import { Developing } from "./Developing.ts"
import { Exhibit, Turn } from "./Guide.ts"
import { Asked, Terminal, textOf } from "./Terminal.ts"

/** Tells one terminal from another: two never begin with the same. */
const keyOf = (turns: ReadonlyArray<Turn>): string =>
  Array.join(
    Array.map(turns, (turn) => Turn.match(turn, { Asked: ({ line }) => textOf(line), Opened: ({ file }) => file })),
    " "
  )

interface Options {
  readonly key: string
  /** The lines that the words name. */
  readonly named: ReadonlyArray<number>
  /** The lines that the words are about right now. */
  readonly meant: ReadonlyArray<number>
  /** Whether to fold away what was there in the step before. */
  readonly folds: boolean
}

export const ExhibitView = <M>(h: Html.H<M>, exhibit: Exhibit, { folds, key, meant, named }: Options) =>
  Exhibit.match(exhibit, {
    // The next version of a file takes the place of this one, line by line.
    Program: ({ lit, program, rows }) =>
      Program(h, { key: `${key}-${program.file}`, props: { ...program, rows, lit, meant, named, folds } }),
    Terminal: ({ turns }) => Terminal(h, { key: `${key}-${keyOf(turns)}`, props: { turns } }),
    Samples: ({ samples }) =>
      h.div
        .key(`${key}-samples`)
        .class("samples")
        .children(Array.map(samples, (code, index) => Sample(h, { key: `${key}-${index}`, props: { code } }))),
    WebPage: ({ address, page }) =>
      h.figure
        .key(`${key}-page`)
        .class("result")
        .children(WebPage(h, { address, page })),
    Result: ({ command, pictures, printed }) =>
      h.figure
        .key(`${key}-result`)
        .class("result")
        .children(
          h.div.class("terminal").children(
            h.div.class("terminal-turn").children(
              h.div.class("terminal-asked").children(Asked(h, command)),
              printed.length > 0 &&
                h.pre.class("code terminal-output").children(
                  Array.map(printed, ({ isError, text }, index) =>
                    h.span
                      .key(`${index}`)
                      .class("terminal-line", isError && "is-error")
                      .children(`${text}\n`)
                  )
                )
            )
          ),
          h.div
            .class("result-pictures")
            .style({ "--pictures": `${pictures.length}` })
            .children(
              Array.map(pictures, ({ frames, name }) => {
                const { href } = Array.lastNonEmpty(frames)
                return frames.length > 1
                  ? Developing(h, { key: `${key}-${name}`, props: { name, frames } })
                  : h.figure
                      .key(`${name} ${href}`)
                      .children(
                        h.img.attrs({ src: href, alt: "", width: "1024", height: "1024" }),
                        name !== "" && h.figcaption.children(name)
                      )
              })
            )
        )
  })
