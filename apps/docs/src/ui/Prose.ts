/** Running text: what someone wrote in Markdown, in the site's look. */
import { Array, Option, pipe, Record, String } from "effect"
import { type Html, Markdown } from "effect/ui/html"
import type { Code } from "../data/Doc.ts"
import { Sample } from "./Sample.ts"

interface Options<M, R> {
  /** The code blocks as code to show, each by its text. */
  readonly code?: Readonly<Record<string, Code>>
  /** Tells this text from others that have code in them too, where one component shows several. */
  readonly id?: string
  readonly views?: Partial<Markdown.Views<M, R>>
}

/** The text of a heading, without its marks. */
export const textOf = (inlines: ReadonlyArray<Markdown.Inline>): string =>
  Array.join(
    Array.map(inlines, (each) => ("value" in each ? each.value : "content" in each ? textOf(each.content) : "")),
    ""
  )

/** The place of a heading on its page. */
export const placeOf = (title: string): string =>
  pipe(String.toLowerCase(title), String.replaceAll(/[^a-z0-9]+/g, "-"), String.replaceAll(/^-|-$/g, ""))

/** What the columns of a table are called: where the page is narrow, a cell says it itself. */
const columnsOf = ({ headerRow }: Markdown.Table): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(headerRow.cells, ({ content }, index) => [
      `--column-${index + 1}`,
      `"${String.replaceAll(textOf(content), /["\\]/g, "\\$&")}"`
    ])
  )

/** More than this doesn't fit on one line of a phone. */
const longest = 30

/** A name stays in one piece. Of something longer, such as a command, each word does that fits on a line. */
export const InlineCode = <M>(h: Html.H<M>, { value }: Markdown.InlineCode) =>
  value.length <= 24 || !String.includes(value, " ")
    ? h.code.children(value)
    : h.code.class("prose-phrase").children(
        Array.flatMap(String.split(value, " "), (word, index) => [
          index > 0 && " ",
          h.span
            .key(`${index}`)
            .class(word.length > longest && "is-long")
            .children(word)
        ])
      )

export const Prose = <M, R = never>(h: Html.H<M>, document: Markdown.Document, options: Options<M, R> = {}) =>
  h.div.class("prose").children(
    ...Markdown.viewBlocks<M, R>(h, document, {
      views: {
        Heading: (_, { content, level }, inside) =>
          h
            .el(`h${level}`)
            .attr("id", placeOf(textOf(content)))
            .children(...inside),
        CodeBlock: (_, { value }, index) =>
          Sample(h, {
            key: `${options.id ?? ""}code-${index}`,
            props: {
              code: Option.getOrElse(
                Option.flatMap(Option.fromUndefinedOr(options.code), (all) => Record.get(all, value)),
                (): Code => ({ source: value, lines: Array.map(String.split(value, "\n"), (text) => [{ text }]) })
              )
            }
          }),
        InlineCode: (_, code) => InlineCode(h, code),
        // A table that is wider than the page moves inside its own place. It stays one, also when its rows are blocks.
        Table: (_, table, head, rows) =>
          h.div.class("prose-table").children(
            h.table
              .attr("role", "table")
              .style(columnsOf(table))
              .children(
                h.thead.attr("role", "rowgroup").children(head),
                h.tbody.attr("role", "rowgroup").children(...rows)
              )
          ),
        TableRow: (_, _row, cells) => h.tr.attr("role", "row").children(...cells),
        TableCell: (_, _cell, content, _alignment, isHeader) =>
          isHeader
            ? h.th.attrs({ role: "columnheader", scope: "col" }).children(...content)
            : h.td.attr("role", "cell").children(...content),
        ...options.views
      }
    })
  )
