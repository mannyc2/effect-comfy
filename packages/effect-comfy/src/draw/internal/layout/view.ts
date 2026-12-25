/**
 * A view with its nodes laid out anew: the nodes, links and groups as parts for
 * the search, and what it finds back as a view.
 */
import * as Geometry from "@effect-diagram/scene/Geometry"
import { Array, Option, Record } from "effect"
import type { Box, Group, Link, Node, Point, WorkflowView } from "../../WorkflowView.ts"
import { titleOn, upright } from "../bodies.ts"
import { fitted } from "../fit.ts"
import { boxOf, type HiddenEnd, labelsAt } from "../labels.ts"
import { lookup } from "../lists.ts"
import type { Measure, Painter, Placed } from "../look.ts"
import type { Theme } from "../../Theme.ts"
import { contains, holds, isPanel, middleOf } from "../names.ts"
import type { Pen } from "../pen.ts"
import * as Panels from "../panels.ts"
import type { Part, Wire } from "./graph.ts"
import type { Scope } from "./groups.ts"
import { search, type Style } from "./search.ts"

// How far the label of a hidden link stays from the next node.
const clear = 4

/** What a layout is for: how it looks, and how large a drawing with these bounds is in the picture. */
export interface Room {
  readonly painter: Painter
  readonly theme: Theme
  /** One to throw away: it measures text, and draws some to do so. */
  readonly pen: Pen
  readonly scaleFor: (bounds: Box) => number
}

/** A node as a part, and how to put it where the part goes. */
interface Laid {
  readonly part: Part
  readonly inputs: ReadonlyArray<Option.Option<number>>
  readonly outputs: ReadonlyArray<Option.Option<number>>
  readonly at: (place: Point) => Node
}

const sourceOf = ({ from }: Pick<Link, "from">): string => `${from.nodeId}/${from.slot}`

// The box of a node with the labels of its hidden links, which are beside their
// sockets and below each other, so that many reach far under a small node.
const withLabels = (
  { id }: Node,
  links: ReadonlyArray<Link>,
  { inputs, outputs, reach }: Pick<Placed, "inputs" | "outputs" | "reach">,
  measure: Measure
): Box => {
  const hidden = Array.filter(links, (link) => link.hidden)
  const endsAt = (key: "from" | "to", sockets: Placed["inputs"]): ReadonlyArray<HiddenEnd> =>
    Array.getSomes(
      Array.map(
        Array.filter(hidden, (link) => link[key].nodeId === id),
        (link) =>
          Option.map(Option.flatten(Array.get(sockets, link[key].slot)), (socket): HiddenEnd => ({
            link,
            side: key === "from" ? "Output" : "Input",
            end: link[key],
            socket
          }))
      )
    )
  const labels = labelsAt([...endsAt("from", outputs), ...endsAt("to", inputs)], measure)
  return Geometry.union([reach, ...Array.map(labels, (label) => Geometry.inflate(boxOf(label), clear))]) ?? reach
}

const layNode = (node: Node, links: ReadonlyArray<Link>, { painter, pen, theme }: Room): Laid => {
  const { width: measure } = pen
  const own = { ...fitted(node, { painter, pen, theme }), position: { x: 0, y: 0 } }
  const placed = isPanel(node) ? Panels.arrange(own, measure) : painter.arrange(own, measure)
  const box = withLabels(node, links, placed, measure)
  const heights = (sockets: Placed["inputs"]) =>
    Array.map(sockets, (socket) => Option.map(socket, ({ y }) => y - box.y))
  return {
    part: {
      // Apart from the ids of groups and ports, whatever a file calls its nodes.
      id: `node ${node.id}`,
      kind: isPanel(node) ? "Whole" : "Node",
      width: box.width,
      height: box.height,
      pinned: node.kind === "Inputs" ? "First" : node.kind === "Outputs" ? "Last" : "No",
      like: node.classType,
      was: node.position
    },
    inputs: heights(placed.inputs),
    outputs: heights(placed.outputs),
    at: ({ x, y }) => ({ ...own, position: { x: x - box.x, y: y - box.y } })
  }
}

const area = ({ box }: Group): number => Math.abs(box.width * box.height)

// Whether a group is around another. Of two with the same box, the first is.
const isAround = (outer: Group, inner: Group): boolean =>
  outer !== inner &&
  contains(outer.box, inner.box) &&
  (area(outer) > area(inner) || (area(outer) === area(inner) && outer.index < inner.index))

const smallest = (groups: ReadonlyArray<Group>): Group | undefined =>
  Array.reduce(groups, undefined as Group | undefined, (best, group) =>
    best === undefined || isAround(best, group) || (!isAround(group, best) && area(group) < area(best)) ? group : best
  )

// The nodes of a view in its groups, by the smallest that each is in. A group
// that is left with no node is left out.
const scopeOf = (
  { groups, nodes }: WorkflowView,
  partOf: (node: Node) => Part,
  titles: ReadonlyMap<number, number>
): Scope => {
  const groupOf = new Map(
    Array.map(
      nodes,
      (node) =>
        [
          node,
          isPanel(node) ? undefined : smallest(Array.filter(groups, ({ box }) => holds(box, middleOf(node))))
        ] as const
    )
  )
  const parentOf = new Map(
    Array.map(groups, (group) => [group, smallest(Array.filter(groups, (other) => isAround(other, group)))] as const)
  )
  const within = (parent: Group | undefined): Scope => ({
    index: parent?.index ?? -1,
    least: parent === undefined ? 0 : (titles.get(parent.index) ?? 0) + 20,
    nodes: Array.map(
      Array.filter(nodes, (node) => groupOf.get(node) === parent),
      (node) => partOf(node)
    ),
    groups: Array.filter(
      Array.map(
        Array.filter(groups, (group) => parentOf.get(group) === parent),
        (group) => within(group)
      ),
      (scope) => scope.nodes.length + scope.groups.length > 0
    )
  })
  return within(undefined)
}

// The links as labels, with a number where more than one output gives a type, so
// that each says which it comes from.
const labeled = (links: ReadonlyArray<Link>): ReadonlyArray<Link> => {
  const sources = Array.groupBy(links, ({ type }) => type)
  const known = Record.map(sources, (those) => Array.dedupe(Array.map(those, (link) => sourceOf(link))))
  return Array.map(links, (link) => {
    const own = Option.getOrElse(Record.get(known, link.type), (): ReadonlyArray<string> => [])
    const name = own.length > 1 ? `${link.type} ${own.indexOf(sourceOf(link)) + 1}` : link.type
    return { ...link, hidden: true, name: Option.orElse(link.name, () => Option.some(name)) }
  })
}

/** The view with its nodes, links and groups where this style has them. */
export const laidOut = (given: WorkflowView, style: Style, room: Room): WorkflowView => {
  const view = style.labels ? { ...given, links: labeled(given.links) } : given
  const laid = new Map(Array.map(view.nodes, (node) => [node, layNode(node, view.links, room)] as const))
  const nodeOf = lookup(Array.map(Array.fromIterable(laid), ([node, each]) => [node.id, each] as const))
  const links = Array.getSomes(
    Array.map(
      Array.filter(view.links, ({ from, hidden, to }) => (style.labels || !hidden) && from.nodeId !== to.nodeId),
      ({ from, id, to }) =>
        Option.flatMap(Option.all([nodeOf(from.nodeId), nodeOf(to.nodeId)]), ([start, end]) =>
          Option.map(
            Option.all([
              Option.flatten(Array.get(start.outputs, from.slot)),
              Option.flatten(Array.get(end.inputs, to.slot))
            ]),
            ([out, into]): Wire => ({
              from: start.part,
              out,
              to: end.part,
              into,
              source: sourceOf({ from }),
              name: id,
              turned: false
            })
          )
        )
    )
  )
  const titles = new Map(
    Array.map(view.groups, (group) => [group.index, room.pen.width(titleOn(group), { size: 20 })] as const)
  )
  const partOf = (node: Node): Part => laid.get(node)?.part ?? layNode(node, [], room).part
  const found = search({ scope: scopeOf(view, (node) => partOf(node), titles), links, titles }, style, room.scaleFor)
  if (found === undefined) {
    return view
  }
  const boxes = new Map(Array.map(found.boxes, ({ box, index }) => [index, box] as const))
  return {
    ...view,
    nodes: Array.map(view.nodes, (node) => {
      const own = laid.get(node)
      const place = own === undefined ? undefined : found.places.get(own.part)
      return own === undefined || place === undefined ? node : own.at(place)
    }),
    links: Array.map(view.links, (link) => ({ ...link, through: [], bends: found.ways.get(link.id) ?? [] })),
    groups: Array.flatMap(view.groups, (group) => {
      const box = boxes.get(group.index)
      return box === undefined ? [] : [{ ...group, box: upright(box) }]
    })
  }
}
