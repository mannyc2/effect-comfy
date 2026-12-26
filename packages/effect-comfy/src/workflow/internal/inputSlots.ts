/**
 * The inputs a node of an API-format workflow has: those its class declares,
 * and those its dynamic inputs expand into for the values the node holds.
 */
import { Array, Option, Order, Predicate, Record, String } from "effect"
import * as GroupRow from "../../internal/groupRow.ts"
import * as NodeSpec from "../NodeSpec.ts"
import * as EditorInputs from "../../internal/editorInputs.ts"

type Inputs = Readonly<Record<string, unknown>>

export const isDynamicCombo = (slot: NodeSpec.InputSlot): boolean => NodeSpec.InputSpec.guards.DynamicCombo(slot.spec)

// How many rows a DynamicGroup has, by the names of the node's inputs: the
// editor does not send the count. `NodeSpec` adds those up to its `min`.
const rowCount = (group: string, inputs: Inputs): number => {
  const rows = Array.getSomes(Array.map(Record.keys(inputs), (name) => GroupRow.read(group, name)))
  const given = Option.filter(Record.get(inputs, group), (count) => Predicate.isNumber(count))
  return Array.max([Option.getOrElse(given, () => 0), ...Array.map(rows, ({ row }) => row + 1)], Order.Number)
}

// The inputs `slot` expands into for this node. An Autogrow's copies count
// only when the workflow sets them or ComfyUI requires them, so a template
// offers the copies the workflow uses rather than all a hundred it could.
const expanded = (slot: NodeSpec.InputSlot, inputs: Inputs): ReadonlyArray<NodeSpec.InputSlot> => {
  const { guards } = NodeSpec.InputSpec
  const value = guards.DynamicGroup(slot.spec)
    ? rowCount(slot.name, inputs)
    : Option.getOrUndefined(Record.get(inputs, slot.name))
  const slots = NodeSpec.expandedInputs(slot, value)
  return guards.Autogrow(slot.spec)
    ? Array.filter(slots, (copy) => copy.required || Record.has(inputs, copy.name))
    : slots
}

/**
 * A node's input slots: its class's own, each DynamicCombo followed by the
 * inputs of the option it holds (`format`, `format.codec`, then
 * `format.codec.encoding`), each DynamicGroup followed by its rows
 * (`loras.0.lora_name`, `loras.1.lora_name`) and each Autogrow by its copies
 * (`images.image0`), as ComfyUI expands them to check a prompt.
 */
export const slotsOf = (slots: ReadonlyArray<NodeSpec.InputSlot>, inputs: Inputs): ReadonlyArray<NodeSpec.InputSlot> =>
  Array.flatMap(slots, (slot) => [slot, ...slotsOf(expanded(slot, inputs), inputs)])

// Whether `input` is one of the dotted names `slot` expands into: one of an
// Autogrow's copies (or an input under one), or any name under another dynamic
// input, whose names depend on the value it holds.
const expandsInto = ({ name, spec }: NodeSpec.InputSlot, input: string): boolean =>
  NodeSpec.InputSpec.guards.Autogrow(spec)
    ? Array.some(
        NodeSpec.autogrowNames(spec.names),
        (copy) => input === `${name}.${copy}` || String.startsWith(input, `${name}.${copy}.`)
      )
    : NodeSpec.InputSpec.isAnyOf(["DynamicCombo", "DynamicGroup", "Dynamic"])(spec) &&
      String.startsWith(input, `${name}.`)

/**
 * Whether a node of the class may set `input`: the class declares it, a
 * dynamic input of the class expands into it, or the editor gives the class an
 * input of its own, which it sends.
 */
export const takes = (spec: NodeSpec.NodeSpec, input: string): boolean =>
  Array.some(spec.inputs, (slot) => slot.name === input || expandsInto(slot, input)) ||
  Array.contains(spec.hidden, input) ||
  EditorInputs.givenByEditor(spec.classType, input)
