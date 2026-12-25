/** Where a layout put the nodes, wires and groups of a workflow, to put them there again. */
import { Schema } from "effect"
import { Box, Point } from "./Doc.ts"

const Place = Schema.Struct({
  ...Point.fields,
  width: Schema.optionalKey(Schema.Finite),
  /** How high each widget is, where the layout says so. */
  heights: Schema.Array(Schema.NullOr(Schema.Finite))
})

/** One canvas. */
export const Placement = Schema.Struct({
  nodes: Schema.Record(Schema.String, Place),
  bends: Schema.Record(Schema.String, Schema.Array(Schema.Struct({ ...Point.fields, angle: Schema.Finite }))),
  groups: Schema.Record(Schema.String, Box)
})
export type Placement = typeof Placement.Type

/** Each canvas of a workflow, by the id of the subgraph's node. */
export const Placements = Schema.Record(Schema.String, Placement)
export type Placements = typeof Placements.Type
