/** Commands, what they printed when the site was built, and the files they made. */
import { Array, Option, Schema, String } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { Line } from "../data/Doc.ts"
import { CodeToken, lineOf } from "../ui/Code.ts"
import { CopyText } from "../ui/CopyText.ts"
import { Icon } from "../ui/Icon.ts"
import { Turn } from "./Guide.ts"

const Message = UiSchema.TaggedEnum({ ClickedCopy: { index: Schema.Int } })

export const textOf = (line: Line): string =>
  Array.join(
    Array.map(line, ({ text }) => text),
    ""
  )

/** The words of a command, each in one piece when the line wraps, as `--out` is. */
const Words = <M>(h: Html.H<M>, text: string, isLast: boolean) =>
  Array.map(String.split(text, isLast ? /(\S+)/ : /(\S+(?=\s))/), (part, index) =>
    index % 2 === 0 ? part : h.span.key(`${index}`).class("terminal-word").children(part)
  )

/** A command as someone types it. */
export const Asked = <M>(h: Html.H<M>, line: Line) =>
  h.pre.class("code").children(
    h.code.children(
      h.span
        .class("line")
        .style({ "--indent": "0" })
        .children(
          Array.map(line, (token, index) =>
            token.kind === undefined
              ? h.span.key(`${index}`).children(Words(h, token.text, index === line.length - 1))
              : CodeToken(h, token)
          )
        )
    )
  )

const Lines = <M>(h: Html.H<M>, lines: ReadonlyArray<Line>) =>
  h.code.children(
    Array.flatMap(lines, (line) => [lineOf(h, line).children(Array.map(line, (token) => CodeToken(h, token))), "\n"])
  )

/** What to copy of it: a command, or the lines of a file. */
const sourceOf = Turn.match({
  Asked: ({ line }) => textOf(line),
  Opened: ({ lines }) =>
    Array.join(
      Array.map(lines, (line) => textOf(line)),
      "\n"
    )
})

export const Terminal = Html.component({
  name: "Terminal",
  props: Schema.Struct({ turns: Schema.Array(Turn) }),
  model: Schema.Struct({ copied: Schema.NullOr(Schema.Int) }),
  message: Message
}).make({
  init: () => ({ copied: null }),
  update: {
    ClickedCopy: ($, { index }) =>
      Option.match(Array.get($.props.turns, index), {
        onNone: () => $.model,
        onSome: (turn) => $.evolve({ copied: index }).run(CopyText.make({ text: sourceOf(turn) }).pipe(Command.asNoop))
      })
  },
  view: (h, { copied }) => {
    const copy = (index: number, what: string) => {
      const isCopied = copied === index && h.isRunning(CopyText)
      return h.button
        .class("sample-copy")
        .attrs({ type: "button", "aria-label": isCopied ? "Copied" : `Copy ${what}` })
        .on("click", Message.ClickedCopy({ index }))
        .children(Icon(h, isCopied ? "check" : "copy"))
    }
    return h.figure.class("terminal").children(
      Array.map(h.props.turns, (turn, index) =>
        Turn.match(turn, {
          Asked: ({ line, output }) =>
            h.div
              .key(`${index}`)
              .class("terminal-turn")
              .children(
                h.div.class("terminal-asked").children(Asked(h, line), copy(index, "the command")),
                output.length > 0 && h.pre.class("code terminal-output").children(Lines(h, output))
              ),
          Opened: ({ file, lines }) =>
            h.div
              .key(`${index}`)
              .class("terminal-turn terminal-file")
              .children(h.p(file), copy(index, "the lines"), h.pre.class("code").children(Lines(h, lines)))
        })
      )
    )
  }
})
