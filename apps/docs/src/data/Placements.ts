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
  groups: Schema.Record(Schema.String, Box),
  /** The wires that show as a name at each end, with that name. A placement from before there were such layouts has none of this. */
  names: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.String)))
})
export type Placement = typeof Placement.Type

/** Each canvas of a workflow, by the id of the subgraph's node. */
export const Placements = Schema.Record(Schema.String, Placement)
export type Placements = typeof Placements.Type
