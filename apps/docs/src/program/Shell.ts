/** The terminals of a run: the command that started it, with what it is given, and what no shown line printed. */
import { Array } from "effect"
import { type Html, HtmlKeyboard } from "effect/ui/html"
import { Picture } from "./Row.ts"
import type { Printed, Saved } from "./rows.ts"

interface Options<M> {
  readonly file: string
  /** What the command line gives it, for a program that takes that. */
  readonly args: string | undefined
  readonly onType: (args: string) => M
  readonly onRun: M
  /** The file of the program that calls it. */
  readonly caller: string | undefined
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

export const hasShell = ({ args, caller, printed }: Pick<Options<never>, "args" | "caller" | "printed">): boolean =>
  args !== undefined || caller !== undefined || printed.length > 0

export const Shell = <M>(h: Html.H<M>, { args, caller, file, isAwaited, onRun, onType, pictures, printed }: Options<M>) => {
  const keys = HtmlKeyboard.shortcuts([{ key: "Enter", message: onRun, whileTyping: true }])
  const [own, others] = [
    Array.filter(printed, ({ isCaller }) => isCaller !== true),
    Array.filter(printed, ({ isCaller }) => isCaller === true)
  ]
  return h.div.class("program-terminal").children(
    args !== undefined &&
      h.label
        .key("args")
        .class("program-args")
        .children(
          h.span(`$ node ${file}`),
          h.input
            .attrs({
              type: "text",
              "aria-label": `What ${file} is given`,
              spellcheck: "false",
              autocomplete: "off"
            })
            .value(args)
            .on("input", ({ value }) => onType(value))
            .on("keydown", (event) => keys(event))
        ),
    args === undefined &&
      caller !== undefined &&
      h.pre.key("own").class("program-command").children(h.span("$ "), `node ${file}`),
    Lines(h, "own", own),
    caller !== undefined && h.pre.key("caller").class("program-command").children(h.span("$ "), `node ${caller}`),
    Lines(h, "caller", others),
    Array.map(caller === undefined ? [] : pictures, (each) => Picture(h, each)),
    caller !== undefined && isAwaited && h.span.key("room").class("program-picture picture-room")
  )
}
