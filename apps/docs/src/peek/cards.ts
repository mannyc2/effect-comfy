/** What a card says of the other end of a link: a name of the reference, or a page. */
import { Array, String } from "effect"
import type { Html } from "effect/ui/html"
import type { Known, Named } from "../reference/Data.ts"
import { NameLink, Says } from "../reference/Name.ts"
import type { AreaId, Entry } from "../search/Entry.ts"
import { CodeBlock } from "../ui/Code.ts"

/** How many names a list in it shows. */
const most = 4

const List = <M>(h: Html.H<M>, words: string, names: ReadonlyArray<Named>) =>
  h.p
    .class("link-card-list")
    .children(
      `${words} `,
      ...Array.flatMap(names.slice(0, most), ({ name, to }, index) => [
        ...(index === 0 ? [] : [", "]),
        h.code.key(to).children(NameLink(h, { name, to }))
      ]),
      names.length > most && ` and ${names.length - most} more`
    )

export const NameCard = <M>(h: Html.H<M>, { from, name, provided = [], reasons = [], says, shape }: Known) =>
  h.div
    .class("link-card-words")
    .children(
      h.p.class("link-card-head is-name").children(h.strong(name), h.span.children(from)),
      says.length > 0 && h.p.children(Says(h, says)),
      shape !== undefined && CodeBlock(h, shape),
      provided.length > 0 && List(h, "Provided by", provided),
      reasons.length > 0 && List(h, "Its reason is one of", reasons)
    )

/** `about` is all that the search finds there: a step of a guide can be about several things that go wrong. */
export const PageCard = <M>(
  h: Html.H<M>,
  {
    about,
    area,
    hasPicture
  }: {
    readonly area: AreaId
    readonly about: Array.NonEmptyReadonlyArray<Entry>
    readonly hasPicture: boolean
  }
) => {
  const [first, ...rest] = about
  const isStep = area === "guides" && first.isWhole !== true
  return [
    hasPicture &&
      area === "workflows" &&
      h.img
        .key(first.href)
        .class("link-card-picture")
        .attrs({ src: `/collection/${String.replace(first.href, /^.*\//, "")}.webp`, alt: "" }),
    h.div
      .class("link-card-words")
      .children(
        h.p
          .class("link-card-head")
          .children(
            h.strong(rest.length === 0 ? first.title : "What can go wrong"),
            h.span.children(isStep ? `Guide: ${first.section}` : area === "guides" ? "Guide" : "Workflow")
          ),
        rest.length === 0
          ? first.says !== undefined && h.p.children(first.says)
          : h.ul.children(Array.map(about, ({ title }) => h.li.key(title).children(title)))
      )
  ]
}
