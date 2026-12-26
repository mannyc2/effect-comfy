/**
 * The outer canvas on its way from one layout to another. Each node goes in one
 * piece, from where it was to where it is to be, and becomes what the new
 * layout makes of it on the way. The wires of the old layout are gone before
 * that, and those of the new one come once the nodes are there. The browser
 * moves all of it, so a large workflow is no slower than a small one.
 */
import { Array, Effect, Option, Record } from "effect"
import type { Scene } from "effect-diagram"
import { DiagramView } from "effect-diagram/ui"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { Box, Level, Node, Point } from "../data/Doc.ts"
import { between, only } from "./bare.ts"
import { duration, pace } from "./pace.ts"

/** Ends once nothing below the element moves any more. For someone who wants less motion that is at once. */
export const WaitForNodes = Mount.make("WaitForNodes", {}, (element: HTMLElement) =>
  Effect.forEach(
    element.getAnimations({ subtree: true }),
    // One that is taken away is over as well.
    ({ finished }) => Effect.ignoreCause(Effect.promise(() => finished)),
    { discard: true }
  )
)

const at = ({ x, y }: Point) => ({ left: `${x}px`, top: `${y}px` })

const Part = <M>(h: Html.H<M>, scene: Scene.Scene, place: Point) =>
  h.div
    .class("drawing")
    .style(at(place))
    .children(DiagramView(h, scene, { scheme: "dark" }))

/** A node of both layouts, at its new place. Its old drawing lies over the new one, corner on corner. */
const Going = <M>(h: Html.H<M>, from: Level, to: Level, before: Node, after: Node) => {
  const [x, y] = [before.box.x - after.box.x, before.box.y - after.box.y]
  return h.div
    .key(after.id)
    .class("travel-node")
    .style({ "--x": `${x}px`, "--y": `${y}px` })
    .children(
      h.div.class("travel-new").children(Part(h, only(to, [after.id]), to.drawing.at)),
      h.div
        .class("travel-old")
        .children(Part(h, only(from, [before.id]), { x: from.drawing.at.x - x, y: from.drawing.at.y - y }))
    )
}

const Nodes = <M>(h: Html.H<M>, from: Level, to: Level) => {
  const old = Record.fromIterableWith(from.nodes, (node) => [node.id, node])
  return h.div.children(
    Array.map(to.nodes, (after) =>
      Option.match(Record.get(old, after.id), {
        onNone: () =>
          h.div
            .key(after.id)
            .class("travel-late")
            .children(Part(h, only(to, [after.id]), to.drawing.at)),
        onSome: (before) => Going(h, from, to, before, after)
      })
    )
  )
}

const Between = <M>(h: Html.H<M>, level: Level) => Part(h, between(level), level.drawing.at)

const boxStyle = (name: string, { height, width, x, y }: Box) => ({
  [`--${name}-x`]: `${x}px`,
  [`--${name}-y`]: `${y}px`,
  [`--${name}-w`]: `${width}px`,
  [`--${name}-h`]: `${height}px`
})

export const Travel = <M>(
  h: Html.H<M>,
  options: {
    readonly from: Level
    readonly to: Level
    /** What the workflow made. It goes along with the node that shows it. */
    readonly picture: string | undefined
    readonly onArrive: M
  }
) => {
  const { from, onArrive, picture, to } = options
  const shown = Option.all([Option.fromUndefinedOr(from.result), Option.fromUndefinedOr(to.result)])
  return h.div
    .class("travel")
    .attr("aria-hidden", "true")
    .style({ "--pace": pace, "--takes": `${duration}ms` })
    .onMount(WaitForNodes().pipe(Mount.map(() => onArrive)))
    .children(
      h.div
        .key("old")
        .class("travel-early")
        .children(h.lazy(Between<M>, from)),
      h.div
        .key("new")
        .class("travel-late")
        .children(h.lazy(Between<M>, to)),
      h.div.key("nodes").children(h.lazy(Nodes<M>, from, to)),
      Option.getOrUndefined(
        Option.map(shown, ([before, after]) =>
          picture === undefined
            ? null
            : h.img
                .key("made")
                .class("made travel-made")
                .attrs({ src: picture, alt: "" })
                .style({ ...boxStyle("from", before.box), ...boxStyle("to", after.box) })
        )
      )
    )
}
