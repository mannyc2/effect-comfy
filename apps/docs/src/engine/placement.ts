/**
 * Where a layout put the nodes, wires and groups of a canvas. Finding the best
 * layout takes a second for a large workflow, and changing a value in it doesn't
 * change where things are. So the build finds it, and the browser uses it again.
 */
import { Array, Option, Record } from "effect"
import type { WorkflowView } from "effect-comfy/draw"
import type { Placement } from "../data/Placements.ts"

export const placementOf = ({ groups, links, nodes }: WorkflowView.WorkflowView): Placement => ({
  nodes: Record.fromEntries(
    Array.map(nodes, ({ id, position, size, widgets }) => [
      id,
      {
        x: position.x,
        y: position.y,
        ...Record.getSomes({ width: Option.map(size, ({ x }) => x) }),
        heights: Array.map(widgets, ({ height }) => height ?? null)
      }
    ])
  ),
  bends: Record.fromEntries(
    Array.map(links, ({ bends = [], id }) => [id, Array.map(bends, ({ angle, x, y }) => ({ x, y, angle }))])
  ),
  groups: Record.fromEntries(Array.map(groups, ({ box, index }) => [`${index}`, box])),
  names: Record.fromEntries(
    Array.map(
      Array.filter(links, ({ hidden }) => hidden),
      ({ id, name }) => [id, Option.getOrNull(name)]
    )
  )
})

const namedIn = (names: NonNullable<Placement["names"]>, link: string) => {
  const name = Record.get(names, link)
  return { hidden: Option.isSome(name), name: Option.flatMap(name, (each) => Option.fromNullOr(each)) }
}

/** The same workflow, maybe with other values, laid out as it was before. */
export const placed = (view: WorkflowView.WorkflowView, at: Placement): WorkflowView.WorkflowView => ({
  ...view,
  nodes: Array.map(view.nodes, (node) =>
    Option.match(Record.get(at.nodes, node.id), {
      onNone: () => node,
      onSome: ({ heights, width, x, y }) => ({
        ...node,
        position: { x, y },
        ...(width !== undefined && { size: Option.some({ x: width, y: 0 }), fitted: true }),
        widgets: Array.map(node.widgets, (widget, index) => ({
          ...widget,
          height: Option.getOrUndefined(Option.flatMapNullishOr(Array.get(heights, index), (height) => height))
        }))
      })
    })
  ),
  links: Array.map(view.links, (link) => ({
    ...link,
    through: [],
    ...(at.names !== undefined && namedIn(at.names, link.id)),
    bends: Option.getOrElse(Record.get(at.bends, link.id), () => [])
  })),
  groups: Array.map(view.groups, (group) => ({
    ...group,
    box: Option.getOrElse(Record.get(at.groups, `${group.index}`), () => group.box)
  }))
})
