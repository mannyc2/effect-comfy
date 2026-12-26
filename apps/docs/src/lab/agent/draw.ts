/** The workflow with the wires that come from the tool, and the node that works lit up. */
import { Array, Option, Record, String } from "effect"
import { Motion, Scene } from "effect-diagram"
import type { Point } from "../../data/Doc.ts"
import type { Between } from "../../diagram/Moving.ts"
import type { DrawnNode, Form } from "./Drawn.ts"
import type { Story } from "./story.ts"
import { type Param, params } from "./wishes.ts"

/** The tool's name is above its first row. */
export const rows = { top: 48, height: 36 }

/** Where the wire of a row starts, at the right edge of the tool. */
export const startOf = ({ card }: Form, param: Param): Point => ({
  x: card.x + card.width,
  y: card.y + rows.top + (params.indexOf(param) + 0.5) * rows.height
})

const feed = "feed-"
/** The tool and its wires are the reader's own, so they have the color of the page's paper. */
const own = "#ecedf0"

interface Spot {
  readonly x: number
  readonly y: number
}

/** The points that bend a wire as the editor does: it leaves its output, and comes to its input, from the side. */
const bend = (from: Spot, to: Spot): readonly [out: Spot, into: Spot] => {
  const pull = Math.hypot(to.x - from.x, to.y - from.y) / 4
  return [
    { x: from.x + pull, y: from.y },
    { x: to.x - pull, y: to.y }
  ]
}

const wire = (from: Point, to: Point) => {
  const [out, into] = bend(from, to)
  return Scene.cubicOutline([{ points: [from.x, from.y, out.x, out.y, into.x, into.y, to.x, to.y], closed: false }])
}

const lookOf = ({ looks, takes }: DrawnNode, picked: ReadonlyArray<Param>) => {
  const sets = Array.intersection(takes, picked)
  return Array.findFirst(
    looks,
    (look) => look.sets.length === sets.length && Array.every(look.sets, (each) => Array.contains(sets, each))
  )
}

/** What the tool can't reach stays in the background, but for the node that has the picture. */
const rest = "rest"

export const sceneOf = (form: Form, picked: ReadonlyArray<Param>, { node: works, steps }: Story): Scene.Scene => {
  const nodes = Array.getSomes(
    Array.map(form.nodes, (node) => Option.map(lookOf(node, picked), (look) => ({ node, look })))
  )
  const feeds = Array.flatMap(nodes, ({ look }) =>
    Array.flatMap(picked, (param) =>
      Option.match(Record.get(look.sockets, param), {
        onNone: () => [],
        onSome: (at): ReadonlyArray<Scene.Mark> => [
          {
            _tag: "Path",
            id: `${feed}${param}`,
            part: `${feed}${param}`,
            role: "edge",
            outline: wire(startOf(form, param), at),
            paint: { fill: "none", stroke: own, strokeWidth: 3 }
          }
        ]
      })
    )
  )
  const drawn = Array.flatMap(nodes, ({ look, node }): ReadonlyArray<Scene.Mark> => {
    const isWorking = Option.contains(works, node.id)
    const marks = Array.map(look.scene.marks, (mark, index) => ({
      ...mark,
      // Each drawing numbers its marks from the start.
      id: `${node.id}/${Array.join(look.sets, "-")}/${index}`,
      ...(!isWorking && !node.saves && node.takes.length === 0 && { group: rest })
    }))
    const { height, width, x, y } = look.box
    const done =
      node.color === "#ff9cf9" && isWorking
        ? Option.match(steps, { onNone: () => 0, onSome: ({ of, step }) => step / of })
        : 0
    return isWorking
      ? [
          ...marks,
          {
            _tag: "Rect",
            id: "works",
            part: "works",
            role: "node",
            x,
            y,
            width: Math.max(width * done, 1),
            height,
            radius: 8,
            paint: { fill: node.color, opacity: 0.2 }
          },
          {
            _tag: "Rect",
            id: "working",
            part: "works",
            role: "node",
            x: x - 3,
            y: y - 3,
            width: width + 6,
            height: height + 6,
            radius: 11,
            paint: { fill: "none", stroke: node.color, strokeWidth: 2.5 }
          }
        ]
      : marks
  })
  return Scene.modify(form.wires, ({ marks }) => ({
    groups: [{ id: rest, opacity: 0.36 }],
    marks: [
      ...Array.map(marks, (mark) => ({ ...mark, id: `${mark.part ?? ""}/${mark.id}`, group: rest })),
      ...feeds,
      ...drawn
    ]
  }))
}

const feedsIn = ({ marks }: Scene.Scene): ReadonlyArray<string> =>
  Array.dedupe(
    Array.getSomes(
      Array.map(marks, ({ part }) =>
        part !== undefined && String.startsWith(part, feed) ? Option.some(part) : Option.none()
      )
    )
  )

/** A new wire grows out of the tool. The rest is there at once. */
export const feeds: Between = (from, to) => {
  const added = Array.difference(feedsIn(to), feedsIn(from))
  return Array.isReadonlyArrayNonEmpty(added)
    ? Motion.timeline([
        { _tag: "Show", scene: to },
        { _tag: "Reveal", targets: added, duration: 420 }
      ])
    : undefined
}
