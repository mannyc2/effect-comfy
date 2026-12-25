/**
 * An opened workflow: its code and its graph as data, with every line, value,
 * socket and wire known by the node and the input that it is of. The build
 * writes one for each page, and the browser makes one when you change a value
 * or open a file of your own.
 */
import { Schema } from "effect"
import { Scene } from "effect-diagram"

export const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })
export type Point = typeof Point.Type

export const Box = Schema.Struct({ ...Point.fields, width: Schema.Finite, height: Schema.Finite })
export type Box = typeof Box.Type

/** A run of characters in a line of code. */
export const Token = Schema.Struct({
  text: Schema.String,
  /** `k` keyword, `s` string, `n` number, `c` comment, `p` punctuation, `e` the name of an error. */
  kind: Schema.optionalKey(Schema.Literals(["k", "s", "n", "c", "p", "e"])),
  /** The type of the output that this name holds, such as `CLIP`. */
  wire: Schema.optionalKey(Schema.String),
  /** The input that this is the value of, by its key in the API format. */
  input: Schema.optionalKey(Schema.String),
  /** This name is where the node's output is given its name. */
  output: Schema.optionalKey(Schema.Literal(true)),
  /** What the compiler says it is. */
  type: Schema.optionalKey(Schema.String),
  /** Where the name leads: to its place in the reference, or in Effect's. */
  to: Schema.optionalKey(Schema.String),
  /** The compiler refuses it. */
  error: Schema.optionalKey(Schema.Literal(true))
})
export type Token = typeof Token.Type

export const Line = Schema.Array(Token)
export type Line = typeof Line.Type

/** Code to show, and the text to copy. */
export const Code = Schema.Struct({
  source: Schema.String,
  lines: Schema.Array(Line),
  /** What the compiler says is wrong, under the line it is about. */
  errors: Schema.optionalKey(Schema.Array(Schema.Struct({ line: Schema.Int, text: Schema.String })))
})
export type Code = typeof Code.Type

/** The lines that write one node, from 0. */
export const Statement = Schema.Struct({ node: Schema.String, from: Schema.Int, to: Schema.Int })
export type Statement = typeof Statement.Type

/** Code whose lines are known by the node they write. */
export const LinkedCode = Schema.Struct({ ...Code.fields, statements: Schema.Array(Statement) })
export type LinkedCode = typeof LinkedCode.Type

/** What an input can be set to, of what a page shows and changes. */
export const Value = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean])
export type Value = typeof Value.Type

/** The end of a wire: a node, and which of its outputs. */
export const Source = Schema.Struct({ node: Schema.String, output: Schema.Int })
export type Source = typeof Source.Type

/** An input by the node that has it. */
export const Key = Schema.Struct({ node: Schema.String, key: Schema.String })
export type Key = typeof Key.Type

/** An input of a node: a value that is set, or a wire that comes in. */
export const Input = Schema.Struct({
  key: Schema.String,
  type: Schema.String,
  /** Its row in the drawing. One that is folded away or comes from the class's defaults can have none. */
  row: Schema.optionalKey(Box),
  /** Where its wire comes in. */
  socket: Schema.optionalKey(Point),
  /** What it is set to, when no wire feeds it. */
  value: Schema.optionalKey(Value),
  from: Schema.optionalKey(Source),
  /** For an input of a subgraph's node, the inputs inside that it is for. */
  sets: Schema.optionalKey(Schema.Array(Key)),
  /** What the author calls it there, when that is not its key. */
  label: Schema.optionalKey(Schema.String)
})
export type Input = typeof Input.Type

export const Output = Schema.Struct({ name: Schema.String, type: Schema.String, socket: Schema.optionalKey(Point) })
export type Output = typeof Output.Type

export const Node = Schema.Struct({
  /** As ComfyUI knows it in a run: `12`, or `57:12` for one in a subgraph. */
  id: Schema.String,
  title: Schema.String,
  classType: Schema.String,
  /** What it is on its canvas. The panels of a subgraph are its inputs and outputs. */
  kind: Schema.Literals(["Node", "Subgraph", "Reroute", "Inputs", "Outputs"]),
  /** The type of its first output, or of its first input when it has none. */
  type: Schema.String,
  /** The colors of its title bar and of what is under it. */
  header: Schema.String,
  body: Schema.String,
  /** All of it, with its title bar. */
  box: Box,
  inputs: Schema.Array(Input),
  outputs: Schema.Array(Output),
  /** It runs. A note doesn't, and a subgraph's own node doesn't either. */
  runs: Schema.Boolean
})
export type Node = typeof Node.Type

export const Wire = Schema.Struct({
  id: Schema.String,
  from: Source,
  to: Key,
  type: Schema.String,
  color: Schema.String,
  path: Schema.String
})
export type Wire = typeof Wire.Type

export const Group = Schema.Struct({ title: Schema.String, color: Schema.String, box: Box })
export type Group = typeof Group.Type

/** What the workflow made, on the node that shows it. */
export const Result = Schema.Struct({ node: Schema.String, href: Schema.String, box: Box })
export type Result = typeof Result.Type

/** How much of its canvas a subgraph's node shows around what is on it. */
export const edge = 60

/** One canvas: the workflow's own, or what is in one of its subgraphs. */
export const Level = Schema.Struct({
  /** Empty for the workflow's own canvas, else the id of the subgraph's node. */
  id: Schema.String,
  title: Schema.String,
  /** Around all that is on it. */
  box: Box,
  /** Where the canvas that its node is on shows it small. The workflow's own canvas is on none. */
  shown: Schema.optionalKey(Box),
  /** The library's drawing, without the canvas behind it, and where its top left corner is. */
  drawing: Schema.Struct({ at: Point, scene: Scene.Schema }),
  groups: Schema.Array(Group),
  nodes: Schema.Array(Node),
  wires: Schema.Array(Wire),
  result: Schema.optionalKey(Result)
})
export type Level = typeof Level.Type

/** What a class says of an input that has a value. */
export const Setting = Schema.Struct({
  key: Schema.String,
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
  usual: Schema.optionalKey(Value),
  min: Schema.optionalKey(Schema.Finite),
  max: Schema.optionalKey(Schema.Finite),
  step: Schema.optionalKey(Schema.Finite),
  choices: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Finite]))),
  multiline: Schema.optionalKey(Schema.Literal(true))
})
export type Setting = typeof Setting.Type

export const NodeClass = Schema.Struct({
  name: Schema.String,
  category: Schema.String,
  text: Schema.optionalKey(Schema.String),
  settings: Schema.Array(Setting),
  /** ComfyUI runs what leads to a node of such a class, and nothing else. */
  isEnd: Schema.optionalKey(Schema.Literal(true)),
  /** It calls a service that has to be paid. */
  isPaid: Schema.optionalKey(Schema.Literal(true)),
  /** All that is known of it is what a workflow with it says. */
  isGuessed: Schema.optionalKey(Schema.Literal(true))
})
export type NodeClass = typeof NodeClass.Type

/** Something for which ComfyUI would refuse the workflow. */
export const Problem = Schema.Struct({
  node: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.String),
  text: Schema.String
})
export type Problem = typeof Problem.Type

/** Where the nodes are: where a layout puts them so that the wires are easy to follow, or where the file has them. */
export const Arrangement = Schema.Literals(["tidy", "saved"])
export type Arrangement = typeof Arrangement.Type

export const Doc = Schema.Struct({
  description: Schema.String,
  arrangement: Arrangement,
  levels: Schema.NonEmptyArray(Level),
  code: Schema.Struct({ typescript: LinkedCode, json: LinkedCode }),
  classes: Schema.Record(Schema.String, NodeClass),
  /** Only for a workflow that someone opened here, whose values can be anything. */
  problems: Schema.optionalKey(Schema.Array(Problem))
})
export type Doc = typeof Doc.Type
