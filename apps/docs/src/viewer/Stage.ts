/** The canvases of a workflow, with a camera over them, what you look at or a run has come to lit, and a target on every node and row. */
import { Array, Option, String, Predicate } from "effect"
import { Scene } from "effect-diagram"
import { DiagramView } from "effect-diagram/ui"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { type Box, edge, type Input, type Level, type Node, type Point, type Wire } from "../data/Doc.ts"
import type { Turn } from "../run/Recording.ts"
import { frameStyle, MoveCamera, Seen } from "./Camera.ts"
import { Icon } from "../ui/Icon.ts"
import { Develop, Previews } from "./Develop.ts"
import { numberName } from "./Scrub.ts"
import { bare } from "./bare.ts"
import type { Size } from "./flight.ts"
import { Travel } from "./Travel.ts"
import {
  type Focus,
  type Frame,
  inputOf,
  isIn,
  type Lighted,
  nameOn,
  type Placed,
  reachedOn,
  type Result,
  wiresOf,
  type World
} from "./world.ts"

const at = ({ height, width, x, y }: Box) => ({
  left: `${x}px`,
  top: `${y}px`,
  width: `${width}px`,
  height: `${height}px`
})
const around = ({ height, width, x, y }: Box, by: number): Box => ({
  x: x - by,
  y: y - by,
  width: width + 2 * by,
  height: height + 2 * by
})

const Scenery = <M>(h: Html.H<M>, { drawing }: Level, scene: Scene.Scene, label: string | undefined) =>
  h.div
    .class("drawing")
    .attr("aria-hidden", label === undefined ? "true" : undefined)
    .style({ left: `${drawing.at.x}px`, top: `${drawing.at.y}px` })
    .children(DiagramView(h, scene, { scheme: "dark", ...(label !== undefined && { label }) }))

const Drawing = <M>(h: Html.H<M>, level: Level) =>
  Scenery(h, level, bare(level), level.id === "" ? level.drawing.scene.description : undefined)

/** Some of what is on a canvas, by the ids of the nodes, without what the workflow made. */
const only = (level: Level, ids: ReadonlyArray<string>): Scene.Scene => {
  const parts = new Set(Array.map(ids, (id) => `node-${nameOn(level, id)}`))
  return Scene.modify(bare(level), ({ marks }) => ({
    marks: Array.filter(marks, (mark) => mark.part !== undefined && parts.has(mark.part))
  }))
}

/** What the workflow made, if one of these nodes shows it. */
const shownBy = ({ result }: Level, ids: ReadonlyArray<string>) =>
  Option.filter(Option.fromUndefinedOr(result), ({ node }) => Array.contains(ids, node))

/** Nodes and wires of a canvas, drawn again over its veil, with what the workflow made if there is an address for it. */
const Over = <M>(
  h: Html.H<M>,
  level: Level,
  ids: ReadonlyArray<string>,
  wires: ReadonlyArray<Wire>,
  picture?: string
) =>
  h.div.class("over").children(
    h.svg
      .class("wires")
      .attr("aria-hidden", "true")
      .children(
        Array.map(wires, ({ color, id, path }) =>
          h.g
            .key(id)
            .children(
              h.path.class("wire-casing").attr("d", path),
              h.path.class("wire").attrs({ d: path, stroke: color, pathLength: "1" })
            )
        )
      ),
    Scenery(h, level, only(level, ids), undefined),
    ...Option.match(shownBy(level, ids), {
      onNone: () => [],
      onSome: (result) => (picture === undefined ? [] : [Made(h, result, picture)])
    })
  )

/** A node with the nodes that its wires lead to. */
const litBy = ({
  found,
  input
}: Lighted): { readonly ids: ReadonlyArray<string>; readonly wires: ReadonlyArray<Wire> } => {
  const wires = wiresOf(found, input)
  return {
    wires,
    ids: Array.dedupe([
      found.node.id,
      ...Array.map(wires, ({ from }) => from.node),
      ...Array.map(wires, ({ to }) => to.node)
    ])
  }
}
const Lit = <M>(
  h: Html.H<M>,
  found: Lighted["found"],
  input: string | undefined,
  picture: string | undefined,
  isStale: boolean
) => {
  const { ids, wires } = litBy({ found, input })
  return h.div.class("made-picture", isStale && "is-stale").children(Over(h, found.level, ids, wires, picture))
}

/** What a run has come to on a canvas. Both lists are of ids with spaces between them, which stay equal while nothing changes. */
const Ran = <M>(h: Html.H<M>, level: Level, started: string, ended: string) => {
  const [here, over] = [String.split(started, " "), String.split(ended, " ")]
  return Over(
    h,
    level,
    here,
    Array.filter(level.wires, ({ from, to }) => Array.contains(over, from.node) && Array.contains(here, to.node))
  )
}

/** Around the node that works. It fills up with the steps. */
const Working = <M>(
  h: Html.H<M>,
  { box, type }: Node,
  now: NonNullable<Turn["now"]>,
  isInside: boolean,
  isBroken: boolean
) =>
  h.div
    .key("working")
    .class("working", isInside && "is-inside", isBroken && "is-broken")
    .attr("data-wire", type)
    .style({ ...at(box), "--share": `${now.share}`, "--lasts": `${now.lasts}ms` })
    .children(!isInside && h.span.key(`${now.step}`).class("working-fill"))

/** What the workflow made, over the drawing's own picture of it, so that a page transition can take it along. */
const Made = <M>(h: Html.H<M>, { box }: Pick<Result, "box">, href: string) =>
  h.img.class("made").attrs({ src: href, alt: "" }).style(at(box))

/** Over a picture that isn't what the workflow makes any more, or where there is none yet. */
const Unmade = <M>(
  h: Html.H<M>,
  { box }: Result,
  { isEmpty, isStale, onRun }: { readonly isEmpty: boolean; readonly isStale: boolean; readonly onRun: M }
) =>
  h.div
    .class("stale", isEmpty && "is-empty")
    .style({ ...at(box), "--across": `${Math.min(box.width, box.height * 1.6)}px` })
    .children(
      h.button
        .attrs({ type: "button" })
        .on("click", onRun)
        .children(Icon(h, "play"), isStale ? "Run it with your changes" : "Run it")
    )

/** Where an input is on its node: its row, or a strip beside its socket. */
const stripOf = ({ box }: Node, { row, socket }: Input): Option.Option<Box> =>
  Option.orElse(Option.fromUndefinedOr(row), () =>
    Option.map(Option.fromUndefinedOr(socket), ({ y }) => ({
      x: box.x,
      y: y - 11,
      width: box.width * 0.62,
      height: 22
    }))
  )

/** Where a cable to it ends. */
const endOf = ({ found: { node }, input }: Lighted): Point => {
  const { box } = node
  const strip = Option.flatMap(inputOf(node, input), (each) => stripOf(node, each))
  return Option.match(strip, {
    onNone: () => ({ x: box.x, y: box.y + Math.min(16, box.height / 2) }),
    onSome: ({ height, y }) => ({ x: box.x, y: y + height / 2 })
  })
}
const nameOfEnd = ({ found, input = "" }: Lighted): string => `${found.node.id}/${input}`
/** Finds where a cable to something that is lit ends. */
export const endAt = (lighted: Lighted): string => `[data-end="${nameOfEnd(lighted)}"]`

const CableEnd = <M>(h: Html.H<M>, lighted: Lighted) => {
  const { x, y } = endOf(lighted)
  return h.span
    .key("end")
    .class("cable-end")
    .attrs({ "data-end": nameOfEnd(lighted), "aria-hidden": "true" })
    .style({ left: `${x}px`, top: `${y}px` })
}

export interface Handlers<M> {
  readonly onPick: (focus: Focus) => M
  readonly onPoint: (focus: Focus) => M
  readonly onLeave: M
}

const Spot = <M>(
  h: Html.H<M>,
  node: Node,
  state: "none" | "pointed" | "chosen",
  input: string | undefined,
  { onLeave, onPick, onPoint }: Handlers<M>
) => {
  const strips = state === "none" ? [] : Array.map(node.inputs, (each) => [each, stripOf(node, each)] as const)
  return h.div
    .key(node.id)
    .class("spot-node", state !== "none" && `is-${state}`)
    .attr("data-cable-under", "")
    .style(at(node.box))
    .on("pointerenter", onPoint({ node: node.id }))
    .on("pointerleave", onLeave)
    .children(
      h.button
        .attrs({ type: "button", tabindex: "-1", "aria-label": node.title, "aria-pressed": `${state === "chosen"}` })
        .on("click", onPick({ node: node.id })),
      Array.map(strips, ([{ key, value }, strip]) =>
        Option.getOrUndefined(
          Option.map(strip, (box) =>
            h.button
              .key(key)
              .class("spot-row", key === input && "is-chosen")
              .attrs({
                type: "button",
                tabindex: "-1",
                "aria-label": `${key} of ${node.title}`,
                // It moves the number then, and not the camera.
                "data-number": Predicate.isNumber(value) ? numberName({ node: node.id, key }) : undefined
              })
              .style(at({ ...box, x: box.x - node.box.x, y: box.y - node.box.y }))
              .on("click", onPick({ node: node.id, input: key }))
              .on("pointerenter", onPoint({ node: node.id, input: key }))
              .on("pointerleave", onPoint({ node: node.id }))
          )
        )
      )
    )
}

// The outer canvas has no end, so its veil is larger than any window.
const farAway = 6000

const isAt = (one: Option.Option<Lighted>, node: Node) => Option.exists(one, ({ found }) => found.node === node)

export const Stage = <M>(
  h: Html.H<M>,
  options: {
    readonly world: World
    readonly frame: Frame
    readonly whole: Frame
    /** The canvases to draw: the outer one, and what is near enough to be seen. One comes after the one it is on. */
    readonly drawn: ReadonlyArray<Placed>
    /** The canvas that the camera is in. */
    readonly inside: Placed
    readonly chosen: Option.Option<Lighted>
    readonly pointed: Option.Option<Lighted>
    /** How far a run is. What it hasn't come to is dimmed. */
    readonly turn: Turn | undefined
    /** What the workflow made, when that is not the recipe's own picture. */
    readonly picture: string | undefined
    /** The workflow makes something else by now. */
    readonly isStale: boolean
    /** The outer canvas as it was, while its nodes go from there to where they are now. */
    readonly from: Level | undefined
    readonly onArrive: M
    readonly onRun: M
    readonly handlers: Handlers<M>
    readonly onMove: (frame: Frame) => M
    /** The pane has another size, or its first. */
    readonly onSize?: ((size: Size) => M) | undefined
    /** Someone pressed where there is nothing. */
    readonly onLeaveAll: M
    readonly name: string
  }
) => {
  const {
    chosen,
    drawn,
    frame,
    from,
    handlers,
    inside,
    isStale,
    name,
    onArrive,
    onLeaveAll,
    onMove,
    onRun,
    onSize,
    picture,
    pointed,
    turn,
    whole,
    world
  } = options
  const running = turn !== undefined && turn.now !== null ? turn : undefined
  const shown = Option.orElse(pointed, () => (turn === undefined ? chosen : Option.none()))
  // What a run has come to is what is lit then, and a node that someone points at has a line around it.
  const over = running === undefined ? shown : Option.none()
  const closest = 2.4 / Math.min(...Array.map(world.levels, ({ place }) => place.scale))
  const lit = Option.match(shown, { onNone: () => [], onSome: (each) => litBy(each).ids })

  /** A workflow that nobody ran has no picture. */
  const hrefOf = (own: string | undefined): string | undefined => picture ?? (own === "" ? undefined : own)

  const canvas = (placed: Placed) => {
    const { level, place } = placed
    const { id } = level
    const isInner = id !== ""
    // The canvases that the one with the camera is on are behind it.
    const isBehind = isIn(inside.level.id, id) || (!isInner && inside.level.id !== "")
    const room = around(level.box, isInner ? edge : farAway)
    const isClear = running === undefined && Array.some(lit, (node) => node === id || isIn(id, node))
    const made = Option.filter(world.result, (result) => result.level === level)
    const isEmpty = Option.exists(made, ({ href }) => hrefOf(href) === undefined)
    return h.div
      .key(`level-${id}`)
      .class("level", isInner && "is-inner", (isBehind || id === inside.level.id) && "is-around")
      .style({ "--scale": `${place.scale}`, "--left": `${place.x}`, "--top": `${place.y}` })
      .children(
        isInner && h.div.key("window").class("window").style(at(room)),
        h.div.key("drawing").children(h.lazy(Drawing<M>, level)),
        Option.getOrUndefined(
          Option.map(
            Option.flatMap(made, (result) =>
              Option.map(Option.fromUndefinedOr(hrefOf(result.href)), (href) => ({ result, href }))
            ),
            ({ href, result }) =>
              h.div
                .key("made")
                .class("made-picture", isStale && "is-stale")
                .children(h.lazy(Made<M>, result, href))
          )
        ),
        h.div
          .key("veil")
          .class("veil", isClear && "is-clear")
          .style(at(room)),
        running !== undefined && runOn(placed, running, made),
        Option.getOrUndefined(
          Option.map(
            Option.filter(over, ({ found }) => found.level === level),
            ({ found, input }) =>
              h.div.key("lit").children(h.lazy(Lit<M>, found, input, hrefOf(level.result?.href), isStale))
          )
        ),
        !isBehind &&
          h.div.key("spots").children(
            Array.map(level.nodes, (node) => {
              const state = isAt(pointed, node)
                ? "pointed"
                : running === undefined && isAt(chosen, node)
                  ? "chosen"
                  : "none"
              const one = state === "pointed" ? pointed : state === "chosen" ? chosen : Option.none()
              const input = Option.getOrUndefined(one)?.input
              return h.lazy(Spot<M>, node, state, input, handlers)
            })
          ),
        running === undefined && (isStale || isEmpty) && !isBehind
          ? Option.getOrUndefined(
              Option.map(made, (result) => h.div.key("stale").children(Unmade(h, result, { isEmpty, isStale, onRun })))
            )
          : undefined,
        Option.getOrUndefined(
          Option.map(
            Option.filter(shown, ({ found }) => found.level === level),
            (lighted) => CableEnd(h, lighted)
          )
        )
      )
  }

  const runOn = ({ level }: Placed, run: Turn, made: Option.Option<Result>) => {
    const { broke, now, picture: share, preview } = run
    const { ended, started } = reachedOn(level, run)
    const working =
      now === null ? Option.none() : Array.findFirst(level.nodes, ({ id }) => id === now.node || isIn(now.node, id))
    return h.div
      .key("ran")
      .class("ran")
      .children(
        h.lazy(Ran<M>, level, Array.join(started, " "), Array.join(ended, " ")),
        Option.getOrUndefined(
          Option.map(
            working,
            (node) => now !== null && Working(h, node, now, node.id !== now.node, broke !== undefined)
          )
        ),
        Option.getOrUndefined(
          Option.map(made, ({ box, href }) =>
            h.div
              .key("developing")
              .class("developing")
              .style(at(box))
              .children(
                h.div
                  .key("from")
                  .children(
                    Option.getOrNull(
                      Option.map(Option.fromUndefinedOr(hrefOf(href)), (each) => Develop(h, { href: each, share }))
                    )
                  ),
                preview !== undefined && h.div.key("previews").children(Previews(h, { href: preview }))
              )
          )
        )
      )
  }

  return h.div
    .class("stage canvas-scope")
    .attrs({
      tabindex: "0",
      role: "group",
      "aria-label": `${name}. The arrow keys move the view.`,
      "data-cable-room": "",
      "data-lit":
        running !== undefined ? "run" : Option.isSome(pointed) ? "pointed" : Option.isSome(shown) ? "chosen" : undefined
    })
    .style(frameStyle(frame))
    .on("click", onLeaveAll)
    .onMount(
      MoveCamera({ frame, whole, closest, isEscort: from !== undefined }).pipe(
        Mount.map((seen) =>
          Seen.guards.Moved(seen) ? onMove(seen.frame) : onSize === undefined ? Component.noop : onSize(seen.size)
        )
      )
    )
    .children(
      h.div.class("world").children(
        from === undefined
          ? Array.map(drawn, (placed) => canvas(placed))
          : h.div
              .key("travel")
              .class("level")
              .style({ "--scale": "1", "--left": "0", "--top": "0" })
              .children(
                Travel(h, {
                  key: "travel",
                  props: {
                    from,
                    to: world.levels[0].level,
                    picture: hrefOf(world.levels[0].level.result?.href) ?? null
                  },
                  onEmit: { Arrived: () => onArrive }
                })
              )
      )
    )
}
