/** Two workflows compared, as data: what is different, the lines that write it, and one graph that has both. */
import { Schema } from "effect"
import { Scene } from "effect-diagram"
import { Box, Point } from "../../data/Doc.ts"
import { ModelFile } from "../../data/RecipePage.ts"
import { Hunk } from "./hunks.ts"
import { Whose } from "./pairs.ts"

/** What two workflows can differ in, in the order that it matters. */
export const Matter = Schema.Literals(["models", "making", "asked"])
export type Matter = typeof Matter.Type

export const Change = Schema.Struct({
  key: Schema.String,
  /** What someone asked for, a value that is set, or where a wire comes from. */
  about: Schema.Literals(["asked", "set", "wired"]),
  a: Schema.optionalKey(Schema.String),
  b: Schema.optionalKey(Schema.String)
})
export type Change = typeof Change.Type

/** A node of the graph that has both. */
export const Part = Schema.Struct({
  id: Schema.String,
  whose: Whose,
  title: Schema.String,
  classType: Schema.String,
  /** The type of its first output, or of its first input when it has none. */
  type: Schema.String,
  /** None for a node that is the same in both. */
  matter: Schema.optionalKey(Matter),
  changes: Schema.Array(Change),
  /** The model files that it loads, for a node that only one has. */
  files: Schema.Array(Schema.String),
  /** The node of the other one that is wired to the same input in its place. */
  instead: Schema.optionalKey(Schema.String)
})
export type Part = typeof Part.Type

/** The graph of one of the two or of both. A node has the same place in all three. */
export const Drawn = Schema.Struct({
  drawing: Schema.Struct({ at: Point, scene: Scene.Schema }),
  boxes: Schema.Record(Schema.String, Box)
})
export type Drawn = typeof Drawn.Type

export const Side = Schema.Struct({
  /** How many nodes it has that run. */
  size: Schema.Int,
  /** What is behind a switch that is off. */
  off: Schema.Array(Schema.String),
  /** The model files that it loads when it runs. */
  files: Schema.Array(ModelFile)
})
export type Side = typeof Side.Type

export const Comparison = Schema.Struct({
  a: Side,
  b: Side,
  parts: Schema.Array(Part),
  hunks: Schema.Array(Hunk),
  graph: Schema.Struct({
    /** Around all that is in any of the three. */
    box: Box,
    a: Drawn,
    both: Drawn,
    b: Drawn,
    /** What of it is different: nodes and wires, as the drawing names its parts. */
    loud: Schema.Array(Schema.String)
  }),
  /** What turns the first into the second, as far as setting values can. */
  patch: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown))
})
export type Comparison = typeof Comparison.Type
