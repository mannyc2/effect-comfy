/** The nodes of a run side by side, each as long as it took and in the color of what it puts out. Its name is in it where there is room, and beside it once someone points there. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { short } from "../data/Time.ts"

export interface Stretch {
  readonly title: string
  /** The type of what it puts out. */
  readonly type: string
  readonly from: number
  readonly to: number
  readonly steps: number
}

const tipOf = ({ from, steps, title, to }: Stretch): string =>
  Array.join([title, short(to - from), ...(steps > 1 ? [`${steps} steps`] : [])], " \u{b7} ")

export const Stretches = <M>(
  h: Html.H<M>,
  {
    lasts,
    nodes
  }: { readonly nodes: ReadonlyArray<Stretch>; /** As long as all of it, in seconds. */ readonly lasts: number }
) =>
  h.div.class("stretches").children(
    Array.map(nodes, (node, index) =>
      h.div
        // More than one can begin at the same time, if they take none.
        .key(`${index}`)
        .class("stretch")
        .attrs({ "data-wire": node.type, "data-tip": tipOf(node) })
        .style({ "--from": `${node.from / (lasts || 1)}`, "--share": `${(node.to - node.from) / (lasts || 1)}` })
        .children(h.span.children(node.title))
    )
  )
