/**
 * The graph that two workflows have together, anywhere between the one and
 * the other. What both have stays where it is and steps back. What only one
 * has comes and goes, and a value turns into the other one.
 */
import { Array, Option, Record } from "effect"
import { Curve, Scene, Transition } from "effect-diagram"
import { DiagramView } from "effect-diagram/ui"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { Box } from "../../data/Doc.ts"
import { named } from "../../diagram/named.ts"
import { tied } from "../../diagram/tied.ts"
import { frameStyle, MoveCamera } from "../../viewer/Camera.ts"
import type { Frame } from "../../viewer/world.ts"
import type { Comparison, Drawn, Part } from "./Comparison.ts"

type Graph = Comparison["graph"]

// Room for the badge over a node, and for what a wire goes around.
const edge = 60

/** Half of the way, in the time of the transition. The page says how fast it goes. */
const half = 1000

interface Way {
  readonly at: (share: number) => Scene.Scene
}

/** All three with one corner and one size, so that a point is at the same place in each. */
const placedIn = ({ box }: Graph, { drawing: { at, scene } }: Drawn): Scene.Scene =>
  named(
    Scene.modify(Scene.translate(scene, { x: at.x - box.x + edge, y: at.y - box.y + edge }), () => ({
      width: box.width + 2 * edge,
      height: box.height + 2 * edge
    }))
  )

const wayFor = (graph: Graph): Way => {
  const [a, both, b] = [placedIn(graph, graph.a), placedIn(graph, graph.both), placedIn(graph, graph.b)]
  const between = (from: Scene.Scene, to: Scene.Scene) => {
    const transition = Transition.between(from, to, { duration: half, curve: Curve.linear })
    const tie = tied(from, to)
    return (share: number) => tie(transition.sample(share * half), share)
  }
  const [first, second] = [between(a, both), between(both, b)]
  return {
    at: (share) =>
      share <= 0
        ? a
        : share >= 1
          ? b
          : share === 0.5
            ? both
            : share < 0.5
              ? first(share * 2)
              : second(share * 2 - 1)
  }
}

const ways = new WeakMap<Graph, Way>()
const wayOf = (graph: Graph): Way => {
  const way = ways.get(graph) ?? wayFor(graph)
  ways.set(graph, way)
  return way
}

const isOf = (graph: Graph) => {
  const loud = new Set(graph.loud)
  return (mark: Scene.Mark): boolean => mark.part !== undefined && loud.has(mark.part)
}

/** What a wire is called that comes from a node or goes to it. */
const isWireOf = (part: string, id: string): boolean =>
  part.startsWith(`link-${id}.`) || (part.startsWith("link-") && part.includes(` ${id}.`))

const at = ({ height, width, x, y }: Box) => ({
  left: `${x}px`,
  top: `${y}px`,
  width: `${width}px`,
  height: `${height}px`
})

const Layer = <M>(h: Html.H<M>, scene: Scene.Scene, label: string | undefined) =>
  DiagramView(h, scene, { scheme: "dark", ...(label !== undefined && { label }) })

const Common = <M>(h: Html.H<M>, graph: Graph, share: number, label: string) => {
  const isLoud = isOf(graph)
  return Layer(
    h,
    Scene.filter(wayOf(graph).at(share), (mark) => !isLoud(mark)),
    label
  )
}
const Loud = <M>(h: Html.H<M>, graph: Graph, share: number) => {
  const isLoud = isOf(graph)
  return Layer(
    h,
    Scene.filter(wayOf(graph).at(share), (mark) => isLoud(mark)),
    undefined
  )
}
/** A node and its wires, over all that is dimmed. */
const Lit = <M>(h: Html.H<M>, graph: Graph, share: number, id: string) =>
  Layer(
    h,
    Scene.filter(
      wayOf(graph).at(share),
      ({ part }) => part !== undefined && (part === `node-${id}` || isWireOf(part, id))
    ),
    undefined
  )

/** Where a node is at this share of the way. */
export const boxOf = ({ graph }: Comparison, id: string, share: number): Option.Option<Box> =>
  Option.firstSomeOf([
    Record.get((share < 0.25 ? graph.a : share > 0.75 ? graph.b : graph.both).boxes, id),
    Record.get(graph.both.boxes, id)
  ])

const framed = ({ height, width, x, y }: Box, around: number, most: number): Frame => ({
  x: x + width / 2,
  y: y + height / 2,
  width: width + 2 * around,
  height: height + 2 * around,
  most
})
export const wholeOf = ({ graph }: Comparison): Frame => framed(graph.box, 30, 1)
/** A node with what is around it, as large as the editor shows it. */
export const closeUp = (box: Box): Frame => framed(box, 110, 1.05)

/** Finds where a cable to a node ends. */
export const endAt = (id: string): string => `[data-end="${id}"]`

export interface Handlers<M> {
  readonly onPick: (id: string) => M
  readonly onPoint: (id: string) => M
  readonly onLeave: M
}

const Spot = <M>(
  h: Html.H<M>,
  { id, title }: Part,
  box: Box,
  state: "none" | "pointed" | "chosen",
  { onLeave, onPick, onPoint }: Handlers<M>
) =>
  h.div
    .key(id)
    .class("spot-node", state !== "none" && `is-${state}`)
    .style(at(box))
    .on("pointerenter", onPoint(id))
    .on("pointerleave", onLeave)
    .children(
      h.button
        .attrs({ type: "button", tabindex: "-1", "aria-label": title, "aria-pressed": `${state === "chosen"}` })
        .on("click", onPick(id))
    )

/** Around the nodes that only one has, and whose they are. */
const Marks = <M>(h: Html.H<M>, { graph, parts }: Comparison, a: string, b: string) =>
  h.div.children(
    Array.getSomes(
      Array.map(
        Array.filter(parts, ({ whose }) => whose !== "both"),
        ({ id, whose }) =>
          Option.map(Record.get(graph.both.boxes, id), (box) =>
            h.span
              .key(id)
              .class("whose", `is-${whose}`)
              .style(at(box))
              .children(h.span.children(whose === "a" ? a : b))
          )
      )
    )
  )

export const Graph = <M>(
  h: Html.H<M>,
  options: {
    readonly comparison: Comparison
    /** From the first at 0 to the second at 1. Halfway, both are there. */
    readonly share: number
    readonly frame: Frame
    readonly chosen: string | undefined
    readonly pointed: string | undefined
    readonly handlers: Handlers<M>
    readonly onMove: (frame: Frame) => M
    readonly onLeaveAll: M
    /** What the two are called. */
    readonly names: { readonly a: string; readonly b: string }
  }
) => {
  const { chosen, comparison, frame, handlers, names, onLeaveAll, onMove, pointed, share } = options
  const { graph, parts } = comparison
  const name = `The graph of ${names.a} and ${names.b}`
  const lit = pointed ?? chosen
  const corner = { left: `${graph.box.x - edge}px`, top: `${graph.box.y - edge}px` }
  const drawing = h.div.class("drawing").style(corner)
  const end = lit === undefined ? Option.none() : boxOf(comparison, lit, share)
  return h.div
    .class("stage canvas-scope")
    .attrs({
      tabindex: "0",
      role: "group",
      "aria-label": name,
      "data-lit": pointed !== undefined ? "pointed" : chosen !== undefined ? "chosen" : undefined
    })
    .style(frameStyle(frame))
    .on("click", onLeaveAll)
    .onMount(
      MoveCamera({ frame, whole: wholeOf(comparison), closest: 2.4, isEscort: false }).pipe(
        Mount.map((moved) => onMove(moved))
      )
    )
    .children(
      h.div.class("world").children(
        drawing.key("common").class("common").children(h.lazy(Common<M>, graph, share, name)),
        drawing.key("loud").attr("aria-hidden", "true").children(h.lazy(Loud<M>, graph, share)),
        h.div
          .key("veil")
          .class("veil")
          .style(at({ x: graph.box.x - 6000, y: graph.box.y - 6000, width: 12000 + graph.box.width, height: 12000 + graph.box.height })),
        lit !== undefined &&
          drawing.key("lit").attr("aria-hidden", "true").children(h.lazy(Lit<M>, graph, share, lit)),
        h.div.key("spots").children(
          Array.getSomes(
            Array.map(parts, (part) =>
              Option.map(boxOf(comparison, part.id, share), (box) => {
                const isGone = (share === 0 && part.whose === "b") || (share === 1 && part.whose === "a")
                return isGone
                  ? undefined
                  : h.lazy(
                      Spot<M>,
                      part,
                      box,
                      part.id === pointed ? "pointed" : part.id === chosen ? "chosen" : "none",
                      handlers
                    )
              })
            )
          )
        ),
        h.div
          .key("whose")
          .attr("aria-hidden", "true")
          .style({ "--between": `${1 - Math.abs(share * 2 - 1)}` })
          .children(h.lazy(Marks<M>, comparison, names.a, names.b)),
        Option.getOrUndefined(
          Option.map(end, ({ height, x, y }) =>
            h.span
              .key("end")
              .class("cable-end")
              .attrs({ "data-end": lit, "aria-hidden": "true" })
              .style({ left: `${x}px`, top: `${y + Math.min(16, height / 2)}px` })
          )
        )
      )
    )
}
