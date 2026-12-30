/**
 * What the site knows of ComfyUI's node classes: what each takes and gives, as
 * a drawing and as code, and what the templates connect it with and set it to.
 * `scripts/nodes/classes.ts` writes it.
 */
import { Schema } from "effect"
import { Scene } from "effect-diagram"
import { Box, Line, Point, Setting, Value } from "../../data/Doc.ts"

/** A class at the other end of a wire. */
export const Neighbor = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  /** Where the wire is on it: the key of its input, or the number of its output. */
  at: Schema.String,
  /** In how many places of the templates it is there. None for one that only would fit. */
  count: Schema.Int,
  /** How wide it is when it is folded. */
  width: Schema.Finite
})
export type Neighbor = typeof Neighbor.Type

/** An input that a wire comes to, or an output that wires leave. */
export const Socket = Schema.Struct({
  /** The key of an input, or the number of an output. */
  key: Schema.String,
  label: Schema.String,
  type: Schema.String,
  color: Schema.String,
  isRequired: Schema.optionalKey(Schema.Literal(true)),
  /** Where it is on the open node. */
  at: Point,
  /** What people connect here, most often first. */
  neighbors: Schema.Array(Neighbor),
  /** How many classes more there are than those. */
  others: Schema.Int
})
export type Socket = typeof Socket.Type

/** An input that holds a value. */
export const Field = Schema.Struct({
  ...Setting.fields,
  row: Schema.optionalKey(Box),
  /** What it is set to in the templates, most often first. */
  values: Schema.Array(Schema.Struct({ value: Value, count: Schema.Int })),
  /** In how many places it is set, and how often a wire sets it instead. */
  set: Schema.Int,
  wired: Schema.Int
})
export type Field = typeof Field.Type

/** A workflow of ComfyUI's collection, by what it is called there. */
export const Template = Schema.Struct({ id: Schema.String, title: Schema.String })
export type Template = typeof Template.Type

/** All about one class. */
export const NodeCard = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  category: Schema.String,
  /** What it is for, in our own words. Only the classes that people use most have it. */
  purpose: Schema.optionalKey(Schema.String),
  isEnd: Schema.optionalKey(Schema.Literal(true)),
  isPaid: Schema.optionalKey(Schema.Literal(true)),
  /** How many nodes of it the templates have, how many of the templates have one, and how many there are. */
  nodes: Schema.Int,
  flows: Schema.Int,
  all: Schema.Int,
  /** The node as ComfyUI draws it, with its corner at 0, 0, and how wide it is when it is folded. */
  open: Scene.Schema,
  width: Schema.Finite,
  inputs: Schema.Array(Socket),
  outputs: Schema.Array(Socket),
  fields: Schema.Array(Field),
  /** The statement that writes it. */
  code: Schema.Array(Line),
  /** Templates that have it, those that are opened most often first. */
  used: Schema.Array(Template)
})
export type NodeCard = typeof NodeCard.Type

/** A class in the list of all. */
export const Entry = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  category: Schema.String,
  /** The types that wires can bring to it, and those of its outputs in their order. */
  takes: Schema.Array(Schema.String),
  gives: Schema.Array(Schema.String),
  /** The inputs that it doesn't work without a wire to, each with its type. */
  needs: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  nodes: Schema.Int,
  width: Schema.Finite,
  /** It saves or shows something, also where it gives it back. */
  isEnd: Schema.optionalKey(Schema.Literal(true)),
  isPaid: Schema.optionalKey(Schema.Literal(true))
})
export type Entry = typeof Entry.Type

/** A wire that the templates have: from which class and output to which class and input, its type, and how often. */
export const Tie = Schema.Tuple([Schema.Int, Schema.Int, Schema.Int, Schema.String, Schema.String, Schema.Int])
export type Tie = typeof Tie.Type

export const NodeIndex = Schema.Struct({
  /** How many templates there are, and how many nodes in them. */
  flows: Schema.Int,
  nodes: Schema.Int,
  /** The most used class first. */
  entries: Schema.Array(Entry),
  /** The most frequent first. */
  ties: Schema.Array(Tie)
})
export type NodeIndex = typeof NodeIndex.Type

/** A template as a graph of classes. */
export const Flow = Schema.Struct({
  ...Template.fields,
  /** The class of each node, by its place in the list. */
  nodes: Schema.Array(Schema.Int),
  /** From which node and output to which node and input. */
  wires: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int, Schema.Int, Schema.String]))
})
export type Flow = typeof Flow.Type

/** All templates, those that are opened most often first. */
export const Flows = Schema.Struct({ classes: Schema.Array(Schema.String), flows: Schema.Array(Flow) })
export type Flows = typeof Flows.Type
