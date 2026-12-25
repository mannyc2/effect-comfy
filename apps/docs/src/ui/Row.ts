/** A list of things that each have a page, one under the other: a picture, a name, some words, and a fact at the end. */
import { Array } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"

export interface Row<M, R = never> {
  /** Tells it from the others. */
  readonly key: string
  readonly href: string
  readonly name: string
  /** What tells it from the others, in a sentence or two. */
  readonly words?: string | undefined
  /** It lies in a frame of one size, whatever its own is. */
  readonly picture?: View.Content<M, R> | undefined
  /** A fact to compare the rows by, such as how long a run takes. */
  readonly end?: string | undefined
  /** What else can be done with it, such as an `IconButton` that takes it off the list. */
  readonly action?: View.Content<M, R> | undefined
}

export const Rows = <M, R = never>(h: Html.H<M>, rows: ReadonlyArray<Row<M, R>>) =>
  h.ul.class("rows").children(
    Array.map(rows, ({ action, end, href, key, name, picture, words }) =>
      h.li
        .key(key)
        .class("row")
        .children(
          h.a
            .class("row-link")
            .attr("href", href)
            .children(
              picture !== undefined && h.span.class("row-picture").children(picture),
              h.span
                .class("row-words")
                .children(
                  h.strong.class("row-name").children(name),
                  words !== undefined && h.span.class("row-says").children(words)
                ),
              end !== undefined && h.span.class("row-end").children(end)
            ),
          action
        )
    )
  )
