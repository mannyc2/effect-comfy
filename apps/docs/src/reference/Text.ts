/** A text of the reference. Several are on one page, so its code blocks are known by whose text it is. */
import { Array, Option, Record, String } from "effect"
import type { Html, Markdown } from "effect/ui/html"
import type { Code } from "../data/Doc.ts"
import { Prose } from "../ui/Prose.ts"
import { Sample } from "../ui/Sample.ts"

const plain = (source: string): Code => ({ source, lines: Array.map(String.split(source, "\n"), (text) => [{ text }]) })

export const Text = <M>(
  h: Html.H<M>,
  options: {
    /** Whose text it is. */
    readonly of: string
    readonly document: Markdown.Document
    readonly fences: Readonly<Record<string, Code>>
  }
) =>
  Prose(h, options.document, {
    views: {
      CodeBlock: (html, { value }, index) =>
        Sample(html, {
          key: `text-${options.of}-${index}`,
          props: { code: Option.getOrElse(Record.get(options.fences, value), () => plain(value)) }
        })
    }
  })
