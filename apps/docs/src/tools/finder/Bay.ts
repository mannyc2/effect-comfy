/**
 * What someone has at the left, what they want at the right, and between them
 * what the templates turn into what. With both picked, it is the nodes that
 * get there. A node that someone points at in the list goes between its types.
 */
import { Array, Option, Order } from "effect"
import type { Html } from "effect/ui/html"
import { ToggleGroup } from "effect/ui/kit"
import { DocsRoute } from "../../routes.ts"
import { Pick } from "../../ui/Pick.ts"
import { Folded } from "../Folded.ts"
import { print } from "../nodes/chain.ts"
import type { Entry } from "../nodes/Data.ts"
import type { Known } from "../nodes/known.ts"
import { nothing, type Picked, type Turn } from "./types.ts"
import type { Way } from "./ways.ts"

export type Side = "have" | "want"

/** What someone points at. */
export type Pointed =
  | { readonly on: "type"; readonly side: Side; readonly type: string }
  | { readonly on: "node"; readonly name: string }
  | { readonly on: "way"; readonly way: number }

export interface Handlers<M> {
  readonly onPick: (side: Side, type: string | undefined) => M
  readonly onPoint: (pointed: Pointed) => M
  readonly onLeave: M
}

interface Options<M> {
  readonly rows: ReadonlyArray<string>
  /** The types that have no row, for either side. */
  readonly others: ReadonlyArray<string>
  readonly turns: ReadonlyArray<Turn>
  readonly picked: Picked
  /** How many nodes go with a type, together with what is picked at the other side. */
  readonly countOf: (side: Side, type: string) => number
  readonly pointed: Pointed | null
  /** The node that someone points at. */
  readonly node: Option.Option<Entry>
  /** From one to the other, once both are picked and the templates are there. */
  readonly ways: Option.Option<ReadonlyArray<Way>>
  readonly known: Known
  readonly handlers: Handlers<M>
}

/** The left side has a row more, for nodes that need nothing. Heights are in rows. */
const heightOf = (rows: ReadonlyArray<string>): number => rows.length + 1
const middleOf = (rows: ReadonlyArray<string>, type: string): Option.Option<number> =>
  type === nothing
    ? Option.some(rows.length + 0.5)
    : Option.map(
        Array.findFirstIndex(rows, (each) => each === type),
        (row) => row + 0.5
      )

/** Across a drawing that is 100 wide, and as wide on the page as there is room. */
const across = (from: number, to: number): string => `M0 ${from}C50 ${from} 50 ${to} 100 ${to}`

const Curves = <M>(h: Html.H<M>, rows: ReadonlyArray<string>) =>
  h.svg.attrs({ viewBox: `0 0 100 ${heightOf(rows)}`, preserveAspectRatio: "none", "aria-hidden": "true" })

const Types = <M>(h: Html.H<M>, side: Side, { countOf, handlers, picked, rows }: Options<M>) => {
  const { onLeave, onPick, onPoint } = handlers
  const value = picked[side]
  const all = side === "have" ? [...rows, nothing] : rows
  return ToggleGroup(h, {
    key: side,
    props: {
      orientation: "vertical",
      value: value === undefined ? [] : [value],
      items: Array.map(all, (type) => ({ value: type }))
    },
    onEmit: ({ value: next }) => onPick(side, next[0]),
    view: (group) =>
      group
        .root(h.div.class("bay-types", `is-${side}`))
        .attr("aria-labelledby", `bay-${side}`)
        .children(
          Array.map(all, (type) => {
            const count = countOf(side, type)
            const words = type === nothing ? "No input" : type
            return group
              .item({ element: h.button.class("bay-type", count === 0 && "is-empty"), value: type })
              .attrs({
                "data-wire": type,
                "aria-label": `${words}, ${count === 1 ? "one node" : `${count} nodes`}`
              })
              .on("pointerenter", onPoint({ on: "type", side, type }))
              .on("pointerleave", onLeave)
              .on("focus", onPoint({ on: "type", side, type }))
              .on("blur", onLeave)
              .children(h.span.children(words), h.span.class("bay-count").children(`${count}`))
          })
        )
  })
}

/** What the nodes of the templates take and give, the more of them the heavier. */
const Turns = <M>(h: Html.H<M>, { picked, pointed, rows, turns, ways }: Options<M>, isAway: boolean) => {
  const typeAt = (side: Side): string | undefined =>
    pointed?.on === "type" && pointed.side === side ? pointed.type : picked[side]
  const [have, want] = [typeAt("have"), typeAt("want")]
  const isLit = ({ from, to }: Turn): boolean =>
    Option.isSome(ways)
      ? // Nothing gets from one to the other, but this is as far as each of them gets.
        from === picked.have || to === picked.want
      : (have === undefined || from === have) && (want === undefined || to === want)
  const isAny = have !== undefined || want !== undefined
  const most = Math.max(1, ...Array.map(turns, ({ count }) => count))
  const shown = Array.getSomes(
    Array.map(turns, (turn) =>
      Option.map(Option.all([middleOf(rows, turn.from), middleOf(rows, turn.to)]), ([from, to]) => ({
        ...turn,
        path: across(from, to),
        // A drawing has no color for a line from one type to another, but the page does.
        paint: `turn-${turn.from}-${turn.to}`
      }))
    )
  )
  return Curves(h, rows)
    .key("turns")
    .class("bay-turns", (isAway || Option.exists(ways, (all) => all.length > 0)) && "is-away")
    .children(
      h.defs.children(
        Array.map(shown, ({ from, paint, to }) =>
          h.linearGradient
            .key(paint)
            .attrs({ id: paint, gradientUnits: "userSpaceOnUse", x1: "0", x2: "100", y1: "0", y2: "0" })
            .children(
              h.stop.attrs({ offset: "0.25", "data-wire": from }),
              h.stop.attrs({ offset: "0.75", "data-wire": to })
            )
        )
      ),
      // The light ones lie over the heavy ones, as those do that someone looks at.
      Array.map(
        Array.sortWith(shown, (turn: Turn) => (isAny && isLit(turn) ? 1000 : 0) - turn.count / most, Order.Number),
        (turn) =>
          h.path
            .key(turn.paint)
            .class(isAny && (isLit(turn) ? "is-lit" : "is-dim"))
            .attrs({
              d: turn.path,
              stroke: `url(#${turn.paint})`,
              "stroke-width": (1.25 + 8.75 * Math.sqrt(turn.count / most)).toFixed(2)
            })
      )
    )
}

/** A node between the types that it takes and those that it gives. */
const One = <M>(h: Html.H<M>, { gives, name, takes, title }: Entry, rows: ReadonlyArray<string>) => {
  const placed = (types: ReadonlyArray<string>) =>
    Array.getSomes(Array.map(Array.dedupe(types), (type) => Option.map(middleOf(rows, type), (row) => ({ type, row }))))
  const [left, right] = [placed(takes), placed(gives)]
  const all = Array.map([...left, ...right], ({ row }) => row)
  const at = all.length === 0 ? heightOf(rows) / 2 : (Math.min(...all) + Math.max(...all)) / 2
  return h.div
    .key(`one/${name}`)
    .class("bay-one")
    .style({ "--at": `${at / heightOf(rows)}` })
    .children(
      Curves(h, rows).children(
        Array.map(left, ({ row, type }) => h.path.key(type).attrs({ d: across(row, at), "data-wire": type }))
      ),
      Folded(h, title),
      Curves(h, rows).children(
        Array.map(right, ({ row, type }) => h.path.key(type).attrs({ d: across(at, row), "data-wire": type }))
      )
    )
}

export const wayHref = (way: Way): string =>
  DocsRoute.ToolNode.href({
    params: { name: Option.getOrElse(Array.get(way.nodes, way.at), () => "") },
    search: print(way)
  })

export const timesOf = (count: number): string => (count === 1 ? "1 workflow" : `${count} workflows`)

const Ways = <M>(h: Html.H<M>, options: Options<M>, ways: ReadonlyArray<Way>) => {
  const { handlers, known, picked, pointed, rows } = options
  const { have = nothing, want = "" } = picked
  const height = heightOf(rows)
  const step = Math.min(2.75, height / Math.max(1, ways.length))
  const most = Math.max(1, ...Array.map(ways, ({ templates }) => templates.length))
  const placed = Array.map(ways, (way, index) => ({
    index,
    way,
    at: height / 2 + (index - (ways.length - 1) / 2) * step,
    weight: 1.5 + 6.5 * Math.sqrt(way.templates.length / most),
    isLit:
      pointed === null || pointed.on === "type"
        ? undefined
        : pointed.on === "way"
          ? pointed.way === index
          : way.nodes.includes(pointed.name)
  }))
  const isAny = Array.some(placed, ({ isLit }) => isLit === true)
  const lightOf = (isLit: boolean | undefined) => isAny && (isLit === true ? "is-lit" : "is-dim")
  const Fan = (side: Side, type: string) =>
    Curves(h, rows)
      .key(side)
      .class("bay-fan")
      .attr("data-wire", type)
      .children(
        Array.map(placed, ({ at, index, isLit, weight }) => {
          const row = Option.getOrElse(middleOf(rows, type), () => height / 2)
          return (
            !(side === "have" && type === nothing) &&
            h.path
              .key(`${index}`)
              .class(lightOf(isLit))
              .attrs({ d: side === "have" ? across(row, at) : across(at, row), "stroke-width": weight.toFixed(2) })
          )
        })
      )
  const Wire = (type: string) => h.span.class("bay-wire").attr("data-wire", type)
  return h.div
    .key(`ways/${have}/${want}`)
    .class("bay-ways")
    .children(
      Fan("have", have),
      h.ol.class("bay-ways-list").children(
        Array.map(placed, ({ at, index, isLit, way, weight }) =>
          h.li
            .key(Array.join(way.nodes, " "))
            .style({ "--at": `${at / height}`, "--weight": `${weight.toFixed(2)}px` })
            .children(
              h.a
                .class("bay-way", lightOf(isLit))
                .attr("href", wayHref(way))
                .on("pointerenter", handlers.onPoint({ on: "way", way: index }))
                .on("focus", handlers.onPoint({ on: "way", way: index }))
                .on("pointerleave", handlers.onLeave)
                .on("blur", handlers.onLeave)
                .children(
                  have !== nothing && Wire(have),
                  Array.map(way.nodes, (name, node) => {
                    const wire = way.wires[node]
                    return h.span
                      .key(`${node}`)
                      .class("bay-part")
                      .children(
                        Folded(h, known.titleOf(name).title),
                        wire === undefined ? Wire(want) : Wire(known.typeOf(way, wire))
                      )
                  }),
                  h.span.class("bay-times").children(timesOf(way.templates.length))
                )
            )
        )
      ),
      Fan("want", want)
    )
}

const Name = <M>(h: Html.H<M>, side: Side, words: string) =>
  h.div
    .class("bay-head", `is-${side}`)
    .children(h.h2.attr("id", `bay-${side}`).children(words), h.span.attr("aria-hidden", "true").children("nodes"))

/** One of these gets a row of its own once it is picked. */
const Others = <M>(h: Html.H<M>, side: Side, { handlers, others }: Options<M>) =>
  h.div
    .key(`others-${side}`)
    .class("bay-others", `is-${side}`)
    .children(
      Pick(h, {
        key: side,
        props: {
          name: side === "have" ? "Another type to start from" : "Another type to get to",
          value: "",
          shown: "Other types",
          options: Array.map(others, (type) => ({ value: type, label: type }))
        },
        onEmit: { Picked: ({ value }) => handlers.onPick(side, value) }
      })
    )

export const Bay = <M>(h: Html.H<M>, options: Options<M>) => {
  const { node, picked, rows, ways } = options
  const hasBoth = picked.have !== undefined && picked.want !== undefined
  return h.div
    .class("bay", hasBoth && "has-both")
    .style({ "--rows": `${heightOf(rows)}` })
    .children(
      Name(h, "have", "From"),
      Name(h, "want", "To"),
      Types(h, "have", options),
      // On a small screen it is all that is between them.
      picked.have !== undefined &&
        picked.want !== undefined &&
        h.span
          .key("link")
          .class("bay-link")
          .attr("aria-hidden", "true")
          .children(h.span.attr("data-wire", picked.have), h.span.attr("data-wire", picked.want)),
      h.div
        .key("middle")
        .class("bay-middle")
        .children(
          Turns(h, options, Option.isSome(node) && !hasBoth),
          !hasBoth && Option.getOrUndefined(Option.map(node, (each) => One(h, each, rows))),
          Option.getOrUndefined(Option.map(ways, (all) => all.length > 0 && Ways(h, options, all)))
        ),
      Types(h, "want", options),
      Others(h, "have", options),
      Others(h, "want", options)
    )
}
