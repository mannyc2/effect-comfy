/** What is on a page of the reference, under its headings. The one that is read is marked, and typing keeps those that match. */
import { Array, Schema, String } from "effect"
import type { Html } from "effect/ui/html"
import { SearchField } from "../ui/SearchField.ts"

/** The parts of a page under a heading. A part has its `id` in the page's address. */
export const Group = Schema.Struct({
  title: Schema.String,
  parts: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))
})
export type Group = typeof Group.Type

interface Options<M> {
  readonly groups: ReadonlyArray<Group>
  readonly at: string | null
  readonly filter: string
  readonly onFilter: (text: string) => M
  /** Someone went to a part, and not to it in another tab. */
  readonly onGo: (id: string) => M
}

const keep = (groups: ReadonlyArray<Group>, filter: string): ReadonlyArray<Group> => {
  const wanted = String.toLowerCase(String.trim(filter))
  return Array.filter(
    Array.map(groups, ({ parts, title }) => ({
      title,
      parts: Array.filter(parts, ({ name }) => String.includes(String.toLowerCase(name), wanted))
    })),
    ({ parts }) => parts.length > 0
  )
}

const lists = <M>(h: Html.H<M>, { at, groups, onGo }: Pick<Options<M>, "at" | "groups" | "onGo">) =>
  Array.map(groups, ({ parts, title }) =>
    h.section.key(title).children(
      title !== "" && h.h2(title),
      h.ul.children(
        Array.map(parts, ({ id, name }) =>
          h.li.key(id).children(
            h.a
              .class(at === id && "is-read")
              .attrs({ href: `#${id}`, "data-lists": id })
              .on("click", ({ ctrl, meta, shift }) => (ctrl || meta || shift ? undefined : onGo(id)))
              .children(name)
          )
        )
      )
    )
  )

export const Contents = <M>(h: Html.H<M>, { at, filter, groups, onFilter, onGo }: Options<M>) => {
  const kept = keep(groups, filter)
  const count = Array.reduce(groups, 0, (sum, { parts }) => sum + parts.length)
  return [
    count > 8 &&
      SearchField(h, { name: "Filter what is on this page", value: filter, placeholder: "Filter", onType: onFilter }),
    h.div
      .class("contents-list")
      .attr("data-scrolls", "")
      .children(
        kept.length === 0
          ? h.p.class("contents-none").children("Nothing here has that in its name.")
          : h.div.children(lists(h, { groups: kept, at, onGo }))
      )
  ]
}
