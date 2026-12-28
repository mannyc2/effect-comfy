/** The terminals of a run: the command that started it, and what no shown line printed. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { Picture } from "./Row.ts"
import type { Printed, Saved } from "./rows.ts"

interface Options {
  readonly file: string
  /** The file of the program that calls it. */
  readonly caller: string | undefined
  /** Whether that one starts it too, so that there is one command to type. */
  readonly isStarted: boolean
  readonly printed: ReadonlyArray<Printed>
  /** The pictures that no shown line saved. */
  readonly pictures: ReadonlyArray<Saved>
  /** Whether one is still to come, for what is above to stay where it is. */
  readonly isAwaited: boolean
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

export const Shell = <M>(h: Html.H<M>, { caller, file, isAwaited, isStarted, pictures, printed }: Options) => {
  const [own, others] = [
    Array.filter(printed, ({ isCaller }) => isCaller !== true),
    Array.filter(printed, ({ isCaller }) => isCaller === true)
  ]
  return h.div.class("program-terminal").children(
    caller !== undefined &&
      !isStarted &&
      h.pre.key("own").class("program-command").children(h.span("$ "), `node ${file}`),
    Lines(h, "own", own),
    caller !== undefined && h.pre.key("caller").class("program-command").children(h.span("$ "), `node ${caller}`),
    Lines(h, "caller", others),
    Array.map(caller === undefined ? [] : pictures, (each) => Picture(h, each)),
    caller !== undefined && isAwaited && h.span.key("room").class("program-picture picture-room")
  )
}
