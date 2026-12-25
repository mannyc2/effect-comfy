/**
 * Finds the nodes, groups and subgraphs of a workflow by the names people have
 * for them: an id, or a title, in capitals or not.
 */
import { Array, Option, Record, String } from "effect"
import * as Closest from "../../internal/closest.ts"
import type * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"
import type { Box, Group, Node, Point, WorkflowView } from "../WorkflowView.ts"
import { upright } from "./bodies.ts"
import { titleHeight } from "./rows.ts"

const isCalled = (title: string, name: string): boolean =>
  String.toLowerCase(String.trim(title)) === String.toLowerCase(String.trim(name))

// What the editor calls its own nodes, where that is not their type.
/** Whether a node of this class is a note, which has a text and no sockets. */
export const isNote = (classType: string): boolean => classType === "Note" || classType === "MarkdownNote"

const editorTitles: Readonly<Record<string, string>> = { MarkdownNote: "Markdown Note", PrimitiveNode: "Primitive" }

/** What the editor calls a node: the title it was given, or else what its subgraph or its class is called. */
export const titleOf = (node: EditorWorkflow.Node, called: Option.Option<string>): string =>
  Option.orElse(
    Option.filter(Option.fromUndefinedOr(node.title), (title) => title !== ""),
    () => called
  ).pipe(Option.getOrElse(() => Option.getOrElse(Record.get(editorTitles, node.type), () => node.type)))

/** The nearest of these to a name that none of them is. */
export const closest = (name: string, names: ReadonlyArray<string>): ReadonlyArray<string> =>
  Closest.closest(name, Array.dedupe(names), (each) => [each])

/** Whether a node is one of the two panels beside what is in a subgraph, and no node of the workflow's. */
export const isPanel = ({ kind }: Node): boolean => kind === "Inputs" || kind === "Outputs"

/**
 * The middle of a node, title bar included, which is what the editor counts it
 * to a group by. It takes a collapsed node for 80 wide.
 */
export const middleOf = ({ collapsed, kind, position, size }: Node): Point => {
  const { x, y } = collapsed ? { x: 80, y: 0 } : Option.getOrElse(size, () => ({ x: 140, y: 60 }))
  return { x: position.x + x / 2, y: position.y + (y - (kind === "Reroute" ? 0 : titleHeight)) / 2 }
}

/** Whether a place is in a box. */
export const holds = (box: Box, at: Point): boolean => {
  const { height, width, x, y } = upright(box)
  return at.x >= x && at.x < x + width && at.y >= y && at.y < y + height
}

/** Whether a box is all in another. */
export const contains = (outer: Box, inner: Box): boolean => {
  const [a, b] = [upright(outer), upright(inner)]
  return a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height
}

/**
 * The ids that a node can have here which ComfyUI has this one for: a `:` in it
 * is a `_` where the workflow was in the API format (`EditorWorkflow.fromApi`).
 */
export const spellings = (id: string): ReadonlyArray<string> => [id, String.replaceAll(id, ":", "_")]

/** What these boxes hold: the nodes whose middle is in one, and the groups that are all in one. */
export const partIn = ({ groups, nodes }: WorkflowView, boxes: ReadonlyArray<Box>): EditorWorkflow.Part => {
  const isIn = (test: (box: Box) => boolean) => Array.some(boxes, (box) => test(box))
  return {
    nodes: Array.map(
      Array.filter(nodes, (node) => !isPanel(node) && isIn((box) => holds(box, middleOf(node)))),
      ({ id }) => id
    ),
    groups: Array.map(
      Array.filter(groups, ({ box: inner }) => isIn((box) => contains(box, inner))),
      ({ index }) => index
    )
  }
}

/**
 * The part of a view that goes by this name: the node with this id, or else
 * every node and group with this title, a group with all that is in it.
 */
export const partNamed = (view: WorkflowView, name: string): Option.Option<EditorWorkflow.Part> => {
  const { groups, inside, nodes } = view
  const own = Array.filter(nodes, (node) => !isPanel(node))
  // In a subgraph a node also goes by the id that ComfyUI has for it.
  const known = Option.match(inside, { onNone: () => "", onSome: ({ id }) => `${id}:` })
  const node = Array.findFirst(own, ({ id }) => Array.contains(spellings(name), id) || `${known}${id}` === name)
  if (Option.isSome(node)) {
    return Option.some({ nodes: [node.value.id], groups: [] })
  }
  const held = partIn(
    view,
    Array.map(
      Array.filter(groups, ({ title }) => isCalled(title, name)),
      ({ box }) => box
    )
  )
  const part: EditorWorkflow.Part = {
    nodes: Array.map(
      Array.filter(own, ({ id, title }) => isCalled(title, name) || Array.contains(held.nodes, id)),
      ({ id }) => id
    ),
    groups: held.groups
  }
  return part.nodes.length + part.groups.length > 0 ? Option.some(part) : Option.none()
}

/** Every name that `partNamed` finds a part of this view by. */
export const partNames = ({ groups, nodes }: WorkflowView): ReadonlyArray<string> => [
  ...Array.flatMap(nodes, (node) => (isPanel(node) ? [] : [node.title, node.id])),
  ...Array.map(groups, ({ title }: Group) => title)
]

/** A node that stands for a subgraph, and the id ComfyUI has for it, which starts those of the nodes in it. */
export interface Instance {
  readonly id: string
  readonly title: string
  readonly node: EditorWorkflow.Node
  readonly subgraph: EditorWorkflow.Subgraph
}

// The instances among some nodes, whose ids go on from those they are in.
const instancesAmong = (
  subgraphs: Readonly<Record<string, EditorWorkflow.Subgraph>>,
  nodes: ReadonlyArray<EditorWorkflow.Node>,
  path: string
): ReadonlyArray<Instance> =>
  Array.getSomes(
    Array.map(nodes, (node) =>
      Option.map(Record.get(subgraphs, node.type), (subgraph) => ({
        id: `${path}${node.id}`,
        title: titleOf(node, Option.fromUndefinedOr(subgraph.name)),
        node,
        subgraph
      }))
    )
  )

/** The subgraphs of a normalized workflow by id. */
export const subgraphsOf = ({
  definitions
}: EditorWorkflow.EditorWorkflow): Readonly<Record<string, EditorWorkflow.Subgraph>> =>
  Record.fromIterableBy(definitions?.subgraphs ?? [], ({ id }) => id)

/**
 * The instances in a normalized workflow, those in its subgraphs too. What
 * several instances of one subgraph hold is listed once, in the first: it is
 * the same in all of them.
 */
export const instancesOf = (workflow: EditorWorkflow.EditorWorkflow): ReadonlyArray<Instance> => {
  const subgraphs = subgraphsOf(workflow)
  const all = Array.copy(instancesAmong(subgraphs, workflow.nodes, ""))
  const entered = new Set<string>()
  // It goes on to those that are added on the way.
  for (const { id, subgraph } of all) {
    if (!entered.has(subgraph.id)) {
      entered.add(subgraph.id)
      for (const instance of instancesAmong(subgraphs, subgraph.nodes, `${id}:`)) {
        all.push(instance)
      }
    }
  }
  return all
}

/** The instance of a normalized workflow that ComfyUI has this id for: `12`, or `12:5` for one in that. */
export const instanceAt = (workflow: EditorWorkflow.EditorWorkflow, id: string): Option.Option<Instance> => {
  const subgraphs = subgraphsOf(workflow)
  const [first, ...rest] = String.split(id, ":")
  const among = (nodes: ReadonlyArray<EditorWorkflow.Node>, path: string, own: string) =>
    Array.findFirst(instancesAmong(subgraphs, nodes, path), ({ node }) => `${node.id}` === own)
  return Array.reduce(rest, among(workflow.nodes, "", first), (holder, own) =>
    Option.flatMap(holder, ({ id: path, subgraph }) => among(subgraph.nodes, `${path}:`, own))
  )
}

/** Those of these instances with this title. */
export const titled = (instances: ReadonlyArray<Instance>, name: string): ReadonlyArray<Instance> =>
  Array.filter(instances, ({ title }) => isCalled(title, name))
