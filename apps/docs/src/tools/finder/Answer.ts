/** Under the canvas: how many templates get from one type to the other, or go one of the ways, and what they make. */
import { Array, Option } from "effect"
import type { Html } from "effect/ui/html"
import type { Template } from "../nodes/Data.ts"
import { Seen } from "../nodes/Strip.ts"
import type { Way } from "./ways.ts"

const allOf = (ways: ReadonlyArray<Way>): ReadonlyArray<Template> =>
  Array.dedupeWith(
    Array.flatMap(ways, ({ templates }) => templates),
    (one: Template, other: Template) => one.id === other.id
  )

export const Answer = <M>(
  h: Html.H<M>,
  options: {
    /** From what to what, as the canvas has it. */
    readonly from: string
    readonly to: string
    readonly ways: ReadonlyArray<Way>
    /** The one that someone points at. */
    readonly way: Option.Option<Way>
    /** How many nodes do it by themselves, in a template or not. */
    readonly direct: number
  }
) => {
  const { direct, from, to, way, ways } = options
  const templates = Option.match(way, { onNone: () => allOf(ways), onSome: (each) => each.templates })
  const { length: count } = templates
  if (count === 0) {
    const though = direct === 0 ? "" : `, though ${direct === 1 ? "one node does" : `${direct} nodes do`} it at once`
    return h.p.key("none").children(`No workflow here goes from ${from} to ${to}${though}.`)
  }
  const does = Option.isSome(way)
    ? `${count === 1 ? "goes" : "go"} this way`
    : `${count === 1 ? "gets" : "get"} from ${from} to ${to}`
  return [
    h.p.key("words").children(`${count === 1 ? "One workflow" : `${count} workflows`} here ${does}`),
    Seen(h, Array.take(templates, 8))
  ]
}
