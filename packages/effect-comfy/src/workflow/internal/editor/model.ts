/** The editor's format as a file has it: the schemas of a workflow, its nodes, links and subgraphs. */
import { Schema } from "effect"
import { NullAsMissing } from "../../../internal/nullAsMissing.ts"
import * as Format from "../format.ts"

export const Rest = [Schema.Record(Schema.String, Schema.Unknown)] as const

/**
 * A node id: a number, or a string in legacy group nodes.
 *
 * @since 0.0.0
 * @category models
 */
export const NodeId = Schema.Union([Schema.Finite, Schema.String])

/**
 * @since 0.0.0
 * @category models
 */
export type NodeId = typeof NodeId.Type

/**
 * One input socket of a node. `widget` is set when the socket belongs to a
 * widget, which keeps its value in `widgets_values`.
 *
 * @since 0.0.0
 * @category models
 */
export const InputSlot = Schema.StructWithRest(
  Schema.Struct({
    name: Schema.String,
    type: Schema.optional(Schema.Unknown),
    link: Schema.optional(Schema.NullOr(Schema.Finite)),
    widget: Schema.optional(Schema.Unknown)
  }),
  Rest
)

/**
 * @since 0.0.0
 * @category models
 */
export type InputSlot = typeof InputSlot.Type

/**
 * One output socket of a node.
 *
 * @since 0.0.0
 * @category models
 */
export const OutputSlot = Schema.StructWithRest(
  Schema.Struct({
    name: Schema.String,
    type: Schema.optional(Schema.Unknown),
    links: Schema.optional(Schema.NullOr(Schema.Array(Schema.Finite)))
  }),
  Rest
)

/**
 * A node. `type` is its class, or a subgraph's id for a subgraph instance.
 * `mode` 2 is muted and 4 bypassed. A field that holds `null` is read as left
 * out, as in the editor.
 *
 * @since 0.0.0
 * @category models
 */
export const Node = Schema.StructWithRest(
  Schema.Struct({
    id: NodeId,
    type: Schema.String,
    mode: NullAsMissing(Schema.Finite),
    title: NullAsMissing(Schema.String),
    inputs: NullAsMissing(Schema.Array(InputSlot)),
    outputs: NullAsMissing(Schema.Array(OutputSlot)),
    widgets_values: NullAsMissing(
      Schema.Union([Schema.Array(Schema.Unknown), Schema.Record(Schema.String, Schema.Unknown)])
    ),
    widgets_values_named: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown))
  }),
  Rest
)

/**
 * @since 0.0.0
 * @category models
 */
export type Node = typeof Node.Type

export const TupleLink = Schema.TupleWithRest(
  Schema.Tuple([Schema.Finite, NodeId, Schema.Finite, NodeId, Schema.Finite]),
  [Schema.Unknown]
)

const ObjectLink = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.Finite,
    origin_id: NodeId,
    origin_slot: Schema.Finite,
    target_id: NodeId,
    target_slot: Schema.Finite
  }),
  Rest
)

/**
 * A link: `[id, from, fromSlot, to, toSlot, type]` in version 0.4, an object
 * with the same fields in version 1.
 *
 * @since 0.0.0
 * @category models
 */
export const Link = Schema.Union([TupleLink, ObjectLink])

/**
 * @since 0.0.0
 * @category models
 */
export type Link = typeof Link.Type

/**
 * One input or output of a subgraph.
 *
 * @since 0.0.0
 * @category models
 */
export const SubgraphSlot = Schema.StructWithRest(
  Schema.Struct({ name: Schema.String, type: Schema.optional(Schema.Unknown) }),
  Rest
)

/**
 * @since 0.0.5
 * @category models
 */
export type SubgraphSlot = typeof SubgraphSlot.Type

/**
 * A subgraph definition. Inside it, links from its inputs start at node
 * `-10` and links to its outputs end at node `-20`, each slot indexing
 * `inputs` or `outputs`.
 *
 * @since 0.0.0
 * @category models
 */
export const Subgraph = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.String,
    name: Schema.optional(Schema.String),
    inputs: Schema.optional(Schema.Array(SubgraphSlot)),
    outputs: Schema.optional(Schema.Array(SubgraphSlot)),
    nodes: Schema.Array(Node),
    links: Schema.optional(Schema.Array(Link))
  }),
  Rest
)

/**
 * @since 0.0.0
 * @category models
 */
export type Subgraph = typeof Subgraph.Type

export const Definitions = Schema.StructWithRest(
  Schema.Struct({ subgraphs: Schema.optional(Schema.Array(Subgraph)) }),
  Rest
)

/**
 * A workflow in the editor's format.
 *
 * @since 0.0.0
 * @category models
 */
export const EditorWorkflow = Format.workflowOf(
  "editor",
  Schema.StructWithRest(
    Schema.Struct({
      version: Schema.optional(Schema.Finite),
      nodes: Schema.Array(Node),
      links: NullAsMissing(Schema.Array(Link)),
      extra: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
      definitions: NullAsMissing(Definitions)
    }),
    Rest
  )
)

/**
 * @since 0.0.0
 * @category models
 */
export type EditorWorkflow = typeof EditorWorkflow.Type
