/** Lists of names, with the rest of them behind a word when there are many. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import type { Named } from "./Data.ts"
import { NameLink } from "./Name.ts"

interface Options {
  readonly names: ReadonlyArray<Named>
  /** How many there are to see at first. */
  readonly most: number
}

// One more would take as much room as the word that hides it.
const isAll = ({ most, names }: Options) => names.length <= most + 1

const Name = <M>(h: Html.H<M>, named: Named) => h.code.key(named.to).children(NameLink(h, named))

const joined = <M>(h: Html.H<M>, names: ReadonlyArray<Named>, last: string) =>
  Array.flatMap(names, (named, index) => [index === 0 ? "" : index === names.length - 1 ? last : ", ", Name(h, named)])

/** Those of which one is enough, in a sentence. */
export const NameList = <M>(h: Html.H<M>, options: Options) => {
  const { most, names } = options
  return isAll(options)
    ? h.span.class("name-list").children(joined(h, names, " or "))
    : h.details
        .class("name-list")
        .children(
          h.summary.children(
            ...joined(h, names.slice(0, most), ", "),
            h.span.class("name-list-more").children(" or ", h.u(`${names.length - most} more`))
          ),
          ", ",
          h.span.children(joined(h, names.slice(most), " or "))
        )
}

const Row = <M>(h: Html.H<M>, names: ReadonlyArray<Named>) =>
  h.ul.class("name-row").children(Array.map(names, (named) => h.li.key(named.to).children(Name(h, named))))

/** All of them, each by itself. */
export const NamesInRow = <M>(h: Html.H<M>, options: Options) => {
  const { most, names } = options
  return isAll(options)
    ? Row(h, names)
    : h.div.children(
        Row(h, names.slice(0, most)),
        h.details.class("name-rest").children(h.summary(`${names.length - most} more`), Row(h, names.slice(most)))
      )
}
