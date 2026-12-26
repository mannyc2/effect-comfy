/**
 * The workflow that an agent calls, as ComfyUI shows it. A node that takes a
 * value from the tool looks different, so there is a drawing of it for each set
 * of values that it can take.
 */
import { Schema } from "effect"
import { Scene } from "effect-diagram"
import { Box, Point } from "../../data/Doc.ts"
import { Param } from "./wishes.ts"
import { Seen } from "./Seen.ts"

const Look = Schema.Struct({
  /** What the tool sets of the node. */
  sets: Schema.Array(Param),
  scene: Scene.Schema,
  box: Box,
  /** Where the wires of those come in. */
  sockets: Schema.Record(Schema.String, Point)
})

export const DrawnNode = Schema.Struct({
  id: Schema.String,
  /** All that the tool can set of it. */
  takes: Schema.Array(Param),
  /** The picture comes out of it. */
  saves: Schema.Boolean,
  /** The color of what it gives. */
  color: Schema.String,
  looks: Schema.Array(Look)
})
export type DrawnNode = typeof DrawnNode.Type

export const Form = Schema.Struct({
  width: Schema.Finite,
  height: Schema.Finite,
  /** Where the tool is. */
  card: Box,
  /** Where there is room for the picture. */
  made: Box,
  wires: Scene.Schema,
  nodes: Schema.Array(DrawnNode)
})
export type Form = typeof Form.Type

export const Drawn = Schema.Struct({ wide: Form, narrow: Form, seen: Schema.Array(Seen) })
export type Drawn = typeof Drawn.Type
