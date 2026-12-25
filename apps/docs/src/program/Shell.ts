/** The terminals of a run: the command that started it, and what no shown line printed. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import type { Printed } from "./rows.ts"

interface Options {
  readonly file: string
  /** The file of the program that calls it. */
  readonly caller: string | undefined
  readonly printed: ReadonlyArray<Printed>
}

const Lines = <M>(h: Html.H<M>, name: string, printed: ReadonlyArray<Printed>) =>
  Array.map(printed, ({ isError, text }, index) =>
    h.pre
      .key(`${name}-${index}`)
      .class("program-printed", isError && "is-error")
      .children(text)
  )

export const hasShell = ({ caller, printed }: Pick<Options, "caller" | "printed">): boolean =>
  caller !== undefined || printed.length > 0

export const Shell = <M>(h: Html.H<M>, { caller, file, printed }: Options) => {
  const [own, others] = [
    Array.filter(printed, ({ isCaller }) => isCaller !== true),
    Array.filter(printed, ({ isCaller }) => isCaller === true)
  ]
  return h.div
    .class("program-terminal")
    .children(
      caller !== undefined && h.pre.key("own").class("program-command").children(h.span("$ "), `node ${file}`),
      Lines(h, "own", own),
      caller !== undefined && h.pre.key("caller").class("program-command").children(h.span("$ "), `node ${caller}`),
      Lines(h, "caller", others)
    )
}
