/** The canvas of a node: the node as ComfyUI draws it, and what people connect to each of its sockets. */
import { Array, Option, Order } from "effect"
import { DiagramView } from "effect-diagram/ui"
import type { Html } from "effect/ui/html"
import type { Point } from "../../data/Doc.ts"
import { type Board, folded, type More, type Opened, type Pill, tallest } from "./board.ts"
import type { NodeCard } from "./Data.ts"
import type { Moment, NodeAt, PillAt, WireAt } from "./motion.ts"

const Drawing = <M>(h: Html.H<M>, card: NodeCard) => DiagramView(h, card.open, { scheme: "dark", label: card.title })

const place = ({ x, y }: Point) => ({ left: `${x.toFixed(2)}px`, top: `${y.toFixed(2)}px` })

/** A folded node is as high as the title of an open one, so it unfolds by growing. */
const cutTo = ({ board: { card, height, width }, open }: NodeAt): string | undefined => {
  const [right, bottom] = [(width - card.width) * (1 - open), (height - folded.height) * (1 - open)]
  return open === 1 && card.open.height <= tallest
    ? undefined
    : `inset(-6px ${(right - 8 * open).toFixed(2)}px ${(card.open.height - height + bottom - (card.open.height > tallest ? 0 : 6 * open)).toFixed(2)}px ${-8 * open}px round 12px)`
}

/** Below this, a node that is cut off can hardly be seen. */
const seen = tallest - 60

/** Where a cable from the sheet ends: at a socket, or at the row of a value. */
const Linked = <M>(h: Html.H<M>, { card }: Board, key: string) => {
  const End = (at: Point) =>
    h.span.key("end").class("walk-end").attrs({ "data-end": key, "aria-hidden": "true" }).style(place(at))
  return Option.match(
    Array.findFirst(card.inputs, (socket) => socket.key === key),
    {
      onSome: ({ at }) => [End(at)],
      onNone: () =>
        Option.match(
          Array.findFirst(card.fields, (field) => field.key === key).pipe(Option.flatMapNullishOr(({ row }) => row)),
          {
            onNone: () => [],
            onSome: ({ height, width, x, y }) =>
              y + height > seen
                ? []
                : [
                    h.span
                      .key("row")
                      .class("walk-row")
                      .attr("aria-hidden", "true")
                      .style({ ...place({ x, y }), width: `${width}px`, height: `${height}px` }),
                    End({ x, y: y + height / 2 })
                  ]
          }
        )
    }
  )
}

const Open = <M>(h: Html.H<M>, at: NodeAt, linked: string | null) => {
  const { board, opacity, open } = at
  return h.div
    .key(`node/${board.card.name}/${board.node}`)
    .class("walk-node", board.card.open.height > tallest && "is-cut")
    .attrs({ tabindex: "-1", role: "group", "aria-label": board.card.title })
    .style({ ...place(at), opacity: opacity === 1 ? undefined : opacity.toFixed(3) })
    .children(
      h.div
        .key("ends")
        .class("walk-ends folded-ends")
        .style({
          width: `${board.card.width + (board.width - board.card.width) * open}px`,
          opacity: (1 - open).toFixed(3)
        }),
      h.div
        .key("drawing")
        .class("walk-drawing")
        .style({ "--cut": cutTo(at) })
        .children(h.lazy(Drawing<M>, board.card)),
      linked !== null && open === 1 && h.div.key("linked").children(Linked(h, board, linked))
    )
}

const at = (x: number, y: number): string => `${x.toFixed(1)} ${y.toFixed(1)}`

const wirePath = ({ from, to }: WireAt): string => {
  const bend = Math.max(Math.hypot(to.x - from.x, to.y - from.y) * 0.25, Math.abs(to.x - from.x) * 0.5)

  return `M${at(from.x, from.y)}C${at(from.x + bend, from.y)} ${at(to.x - bend, to.y)} ${at(to.x, to.y)}`
}

export interface Handlers<M> {
  readonly onPoint: (id: string, name: string) => M
  readonly onLeave: M
  readonly onOpen: (opened: Opened | null) => M
}

export const Around = <M>(
  h: Html.H<M>,
  options: {
    readonly moment: Moment
    /** The one that someone points at, by its id. */
    readonly pointed: string | null
    /** The input that someone points at on the sheet, by its key. */
    readonly linked: string | null
    /** Nothing is on its way. */
    readonly isStill: boolean
    readonly hrefOf: (pill: Pill) => string
    /** Where all nodes are that go with a socket. */
    readonly allHref: (more: More) => string
    readonly handlers: Handlers<M>
  }
) => {
  const { allHref, handlers, hrefOf, isStill, linked, moment, pointed } = options
  const isLit = (pill: Pill): boolean => pointed === pill.id || pointed === `${pill.picked.side}/${pill.picked.key}`
  const isAnyLit = linked !== null || (pointed !== null && Array.some(moment.pills, ({ pill }) => isLit(pill)))

  const wire = (placed: WireAt) => {
    const { id, opacity, pill } = placed
    const path = wirePath(placed)
    return h.g
      .key(id)
      .class("walk-wire", `is-${pill.state}`, isAnyLit && (isLit(pill) ? "is-lit" : "is-dim"))
      .style({ opacity: opacity === 1 ? undefined : opacity.toFixed(3) })
      .children(
        h.path.class("walk-casing").attrs({ d: path, "stroke-width": (pill.weight + 3).toFixed(2) }),
        h.path.attrs({ d: path, stroke: pill.color, "stroke-width": pill.weight.toFixed(2) })
      )
  }

  const pillOf = ({ out, pill, ...corner }: PillAt) => {
    const { count, id, picked, state, title, which, width } = pill
    const isLeft = picked.side === "inputs"
    return h.a
      .key(id)
      .class(
        "walk-pill folded",
        isLeft ? "is-left" : "is-right",
        `is-${state}`,
        isAnyLit && (isLit(pill) ? "is-lit" : "is-dim"),
        out < 1 && "is-moving"
      )
      .attrs({
        href: hrefOf(pill),
        "data-wire": pill.type,
        "aria-label": `${title}, ${isLeft ? "for" : "from"} ${picked.key}${count === 0 ? "" : `, ${count} times`}`
      })
      .style({
        ...place(corner),
        width: `${width}px`,
        opacity: out === 1 ? undefined : (out * out).toFixed(3)
      })
      .on("pointerenter", handlers.onPoint(id, picked.name))
      .on("focus", handlers.onPoint(id, picked.name))
      .on("pointerleave", handlers.onLeave)
      .on("blur", handlers.onLeave)
      .children(
        h.span.class("folded-title").children(title),
        (count > 0 || which !== undefined) &&
          h.span
            .class("walk-count")
            .attr("aria-hidden", "true")
            .children(count > 0 && `${count}`, which !== undefined && h.span(which))
      )
  }

  const moreOf = (more: Moment["mores"][number]) => {
    const { count, isOpen, key, opacity, side } = more
    return h.div
      .key(`more/${side}/${key}`)
      .class("walk-more", side === "inputs" ? "is-left" : "is-right")
      .style({ ...place(more), opacity: opacity === 1 ? undefined : opacity.toFixed(3) })
      .children(
        h.button
          .attr("type", "button")
          .on("click", handlers.onOpen(isOpen ? null : { side, key }))
          .children(isOpen ? "Fewer" : `${count} more`),
        isOpen && count > 0 && h.a.attr("href", allHref(more)).children(`${count} rarer`)
      )
  }

  return h.div.class("walk-room").children(
    // Where a finger can stop: at what comes in, at the node, and at what goes out.
    h.span.class("walk-stop"),
    h.span.class("walk-stop is-middle"),
    h.span.class("walk-stop"),
    h.div.class("walk-world").children(
      h.svg
        .key("wires")
        .class("walk-wires")
        .attr("aria-hidden", "true")
        .children(
          // The light ones lie over the heavy ones.
          Array.map(
            Array.sortWith(moment.wires, (each: WireAt) => -each.pill.weight, Order.Number),
            (each) => wire(each)
          )
        ),
      h.div.key("nodes").children(Array.map(moment.nodes, (each) => Open(h, each, linked))),
      h.div
        .key("pills")
        .class("walk-pills", !isStill && "is-moving")
        .children(
          Array.map(moment.pills, (each) => pillOf(each)),
          Array.map(moment.mores, (each) => moreOf(each))
        )
    )
  )
}
