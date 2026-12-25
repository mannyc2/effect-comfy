/**
 * What a workflow's file says of the node classes that this site doesn't know,
 * as most custom ones are. It has the names and types of their sockets, and
 * every value. What the values are called is only in newer files.
 */
import { Array, Option, Order, Predicate, Record, Schema, String } from "effect"
import { EditorWorkflow, type NodeSpec } from "effect-comfy/workflow"
import type { Specs } from "../engine/code.ts"

type Node = EditorWorkflow.Node
type Sent = string | number | boolean

const decodeWidget = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }))
const decodeChoices = Schema.decodeUnknownOption(Schema.Array(Schema.String))

const isList = (value: unknown): value is ReadonlyArray<unknown> => Array.isArray(value)

const modes = ["fixed", "increment", "decrement", "randomize", "increment-wrap"]
const control = "control_after_generate"
const isControl = (name: string): boolean => String.startsWith(name, control)

/** A list in a prompt is a link, and an object is what a node's own script keeps. */
const isSent = (value: unknown): value is Sent =>
  Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value)

/** What a value is called here when the file doesn't say. */
const placeholder = (index: number): string => `value ${index + 1}`
export const isPlaceholder = (name: string): boolean => /^value \d+$/.test(name)

/** Every value that a node saved, by name and in its order. */
const valuesOf = (node: Node): ReadonlyArray<readonly [name: string, value: unknown]> => {
  if (node.widgets_values_named !== undefined) {
    return Record.toEntries(node.widgets_values_named)
  }
  const saved = node.widgets_values ?? []
  if (!isList(saved)) {
    return Record.toEntries(saved)
  }
  const names = Array.map(
    Array.getSomes(Array.map(node.inputs ?? [], ({ widget }) => decodeWidget(widget))),
    ({ name }) => name
  )
  const start = { at: 0, controls: 0, isAfterNumber: false }
  const [, values] = Array.mapAccum(saved, start, ({ at, controls, isAfterNumber }, value, index) => {
    const isMode = isAfterNumber && Predicate.isString(value) && Array.contains(modes, value)
    const name = isMode
      ? controls === 0
        ? control
        : `${control}#${controls}`
      : Option.getOrElse(Array.get(names, at), () => placeholder(index))
    const next = {
      at: isMode ? at : at + 1,
      controls: isMode ? controls + 1 : controls,
      isAfterNumber: Predicate.isNumber(value)
    }
    return [next, [name, value] as const]
  })
  return values
}

/** An input of a class, as one of its nodes has it. */
interface Seen {
  readonly name: string
  readonly type: unknown
  /** None for a socket. */
  readonly value: Option.Option<Sent>
  readonly isLinked: boolean
  /** The editor changes it after each run. */
  readonly isControlled: boolean
}

const seenIn = (node: Node): ReadonlyArray<Seen> => {
  const inputs = node.inputs ?? []
  const named = valuesOf(node)
  const values = Array.getSomes(
    Array.map(named, ([name, value], index) => {
      const input = Array.findFirst(inputs, (each) => each.name === name)
      return Option.map(
        Option.liftPredicate(value, (one) => isSent(one)),
        (sent): Seen => ({
          name,
          type: Option.getOrUndefined(input)?.type,
          value: Option.some(sent),
          isLinked: Option.exists(input, ({ link }) => Predicate.isNotNullish(link)),
          isControlled: Option.exists(Array.get(named, index + 1), ([next]) => isControl(next))
        })
      )
    })
  )
  const sockets = Array.filter(inputs, ({ name }) => !Array.some(named, ([each]) => each === name))
  return [
    ...Array.map(sockets, ({ link, name, type }): Seen => ({
      name,
      type,
      value: Option.none(),
      isLinked: Predicate.isNotNullish(link),
      isControlled: false
    })),
    ...Array.filter(values, ({ name }) => !isControl(name))
  ]
}

const isLong = (value: Sent): boolean =>
  Predicate.isString(value) && (String.includes(value, "\n") || value.length > 80)

/** An input the way that ComfyUI tells of one, from all the nodes that have it. */
const inputOf = (seen: Array.NonEmptyReadonlyArray<Seen>): unknown => {
  const values = Array.dedupe(Array.getSomes(Array.map(seen, ({ value }) => value)))
  const type = Array.findFirst(seen, (each) =>
    Predicate.isNotNullish(each.type) ? Option.some(each.type) : Option.none()
  )
  const choices = Option.flatMap(type, (item) => decodeChoices(item))
  if (Option.isSome(choices)) {
    return [choices.value, {}]
  }
  const name = Option.getOrElse(
    Option.filter(type, (one) => Predicate.isString(one)),
    () => ""
  )
  if (!Array.isReadonlyArrayNonEmpty(values)) {
    return [name === "" ? "*" : name, {}]
  }
  const all = (is: Predicate.Predicate<Sent>) => Array.every(values, is)
  if (all((one) => Predicate.isBoolean(one))) {
    return ["BOOLEAN", {}]
  }
  if (all((one) => Predicate.isNumber(one))) {
    const isWhole = name !== "FLOAT" && all((value) => Number.isInteger(value))
    return isWhole ? ["INT", { [control]: Array.some(seen, ({ isControlled }) => isControlled) }] : ["FLOAT", {}]
  }
  return name === "COMBO" ? [values, {}] : ["STRING", { multiline: Array.some(values, (each) => isLong(each)) }]
}

const isEnd = /save|preview|show|display|view/i

const nameOf = (type: unknown): string => (Predicate.isString(type) && type !== "" ? type : "*")

const definitionOf = (nodes: Array.NonEmptyReadonlyArray<Node>, classType: string): NodeSpec.NodeDefinition => {
  const seen = Array.groupBy(
    Array.flatMap(nodes, (node) => seenIn(node)),
    ({ name }) => name
  )
  const inputs = Record.map(seen, (each) => ({
    input: inputOf(each),
    isNeeded: Array.every(each, ({ isLinked, value }) => isLinked || Option.isSome(value))
  }))
  const those = (isNeeded: boolean) =>
    Record.map(
      Record.filter(inputs, (each) => each.isNeeded === isNeeded),
      ({ input }) => input
    )
  const [{ outputs = [] }] = Array.sortWith(nodes, (node) => -(node.outputs ?? []).length, Order.Number)
  const isUsed = Array.some(nodes, (node) => Array.some(node.outputs ?? [], ({ links }) => (links ?? []).length > 0))
  return {
    name: classType,
    python_module: "custom_nodes",
    output_node: outputs.length === 0 || (!isUsed && isEnd.test(classType)),
    input: { required: those(true), optional: those(false) },
    output: Array.map(outputs, ({ type }) => nameOf(type)),
    output_name: Array.map(outputs, ({ name }) => name)
  }
}

/** The same workflow, with something else in place of each of its nodes, those in subgraphs too. */
const mapNodes = (
  editor: EditorWorkflow.EditorWorkflow,
  change: (node: Node) => Node
): EditorWorkflow.EditorWorkflow => {
  const changed = (nodes: ReadonlyArray<Node>) => Array.map(nodes, (node) => change(node))
  const { definitions } = editor
  return {
    ...editor,
    nodes: changed(editor.nodes),
    ...(definitions !== undefined && {
      definitions: {
        ...definitions,
        subgraphs: Array.map(definitions.subgraphs ?? [], (each) => ({ ...each, nodes: changed(each.nodes) }))
      }
    })
  }
}

export interface Guess {
  /** The workflow, with a name for every value that a node of an unknown class has. */
  readonly editor: EditorWorkflow.EditorWorkflow
  /** What the file tells of those classes. */
  readonly definitions: NodeSpec.ObjectInfo
  /** The classes whose values got their names here. */
  readonly named: ReadonlyArray<string>
}

export const guess = (editor: EditorWorkflow.EditorWorkflow, specs: Specs): Guess => {
  const subgraphs = editor.definitions?.subgraphs ?? []
  const unknown = Array.filter(
    Array.flatMap([editor, ...subgraphs], ({ nodes }) => nodes),
    ({ type }) =>
      !Record.has(specs, type) &&
      !Record.has(EditorWorkflow.builtinVirtualNodes, type) &&
      !Array.some(subgraphs, ({ id }) => id === type)
  )
  const classes = Array.groupBy(unknown, ({ type }) => type)
  // One editor saved the file, which names the values of all nodes or of none.
  const named = Record.filter(classes, (nodes) => Array.some(nodes, (node) => node.widgets_values_named === undefined))
  return {
    editor: mapNodes(editor, (node) =>
      Record.has(named, node.type) ? { ...node, widgets_values_named: Record.fromEntries(valuesOf(node)) } : node
    ),
    definitions: Record.map(classes, (nodes, classType) => definitionOf(nodes, classType)),
    named: Record.keys(named)
  }
}

/** The workflow without the names that its values got here. */
export const withoutNames = (
  editor: EditorWorkflow.EditorWorkflow,
  named: ReadonlyArray<string>
): EditorWorkflow.EditorWorkflow =>
  mapNodes(editor, (node) => {
    const { widgets_values_named: _, ...rest } = node
    return Array.contains(named, node.type) ? rest : node
  })
