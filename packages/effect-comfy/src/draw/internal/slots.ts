/**
 * The sockets of a node: those of its class, and what its file adds to them.
 */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import type * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"
import * as NodeSpec from "../../workflow/NodeSpec.ts"
import type { End, Point, Slot, SlotShape, Widget } from "../WorkflowView.ts"
import { isDrawnByEditor } from "./kinds.ts"
import { largest } from "./lists.ts"
import { decodeNumber, decodeWidgetName, textField, typeText } from "./saved.ts"

const showsType = Schema.is(Schema.Struct({ showOutputText: Schema.Literal(true) }))

// The numbers LiteGraph saves for a socket's shape.
const shapes: ReadonlyMap<number, SlotShape> = new Map<number, SlotShape>([
  [1, "Box"],
  [5, "Arrow"],
  [6, "Grid"],
  [7, "Ring"]
])

const savedShape = (slot: Readonly<Record<string, unknown>>): SlotShape =>
  Option.getOrElse(
    Option.flatMap(
      Option.flatMap(Record.get(slot, "shape"), (value) => decodeNumber(value)),
      (value) => Option.fromUndefinedOr(shapes.get(value))
    ),
    (): SlotShape => "Circle"
  )

/**
 * What the editor calls an input: the label it was given, or else the one its
 * class gives, or else its name. `localized_name` is the name in the language
 * of the editor that saved the file, so it is used only without a class.
 */
export const labelOf = (
  name: string,
  saved: Option.Option<EditorWorkflow.InputSlot>,
  slot: Option.Option<NodeSpec.InputSlot>
): string =>
  Option.firstSomeOf([
    Option.flatMap(saved, (input) => textField(input, "label")),
    Option.flatMap(slot, ({ display }) => Option.fromUndefinedOr(display?.label)),
    Option.isSome(slot) ? Option.none() : Option.flatMap(saved, (input) => textField(input, "localized_name"))
  ]).pipe(Option.getOrElse(() => name))

/**
 * An input of a node and, when the file has it, what the file has. `trimmed` on
 * the head of a list of which the file has more items than the node shows.
 */
export interface Input {
  readonly saved: Option.Option<EditorWorkflow.InputSlot>
  readonly slot: Slot
  readonly trimmed?: boolean
}

// Whether the editor draws an input as a socket and nothing else.
const isSocket = (slot: NodeSpec.InputSlot): boolean =>
  slot.forceInput || (NodeSpec.InputSpec.guards.Link(slot.spec) && slot.socketless !== true)

/** The type of a list of inputs that grows. */
export const listType = "COMFY_AUTOGROW_V3"

const headOf = (list: NodeSpec.InputSlot): Slot => ({
  name: list.name,
  label: labelOf(list.name, Option.none(), Option.some(list)),
  type: listType,
  shape: "Circle",
  linked: false,
  widget: Option.none(),
  list: Option.some("Head"),
  advanced: false
})

// The inputs that a list shows, and those it does not: up to the last that is
// linked, or as many as the class asks for, and an empty one after them.
const grown = (
  list: NodeSpec.InputSlot,
  asked: number,
  savedAs: (name: string) => Option.Option<EditorWorkflow.InputSlot>
): [shown: Array<NodeSpec.InputSlot>, others: Array<NodeSpec.InputSlot>] => {
  const all = NodeSpec.expandedInputs(list, undefined)
  const linked = Array.findLastIndex(all, ({ name }) =>
    Option.exists(savedAs(name), ({ link }) => Predicate.isNotNullish(link))
  )
  return Array.splitAt(
    all,
    Math.max(asked, Option.match(linked, { onNone: () => 0, onSome: (index) => index + 1 })) + 1
  )
}

// The inputs of a class, each choice followed by those its option adds
// (`format.codec`), if it adds them.
const chosenInputs = (
  inputs: ReadonlyArray<NodeSpec.InputSlot>,
  valueOf: (name: string) => unknown,
  adds: (name: string) => boolean
): ReadonlyArray<NodeSpec.InputSlot> =>
  Array.flatMap(inputs, (slot) =>
    NodeSpec.InputSpec.guards.Autogrow(slot.spec) || !adds(slot.name)
      ? [slot]
      : [slot, ...chosenInputs(NodeSpec.expandedInputs(slot, valueOf(slot.name)), valueOf, adds)]
  )

/** Whether an input is one of those that another adds (`model.seed` of `model`). */
export const isUnder = (name: string, owner: string): boolean => String.startsWith(name, `${owner}.`)

// The inputs of a subgraph's node with what it has of its own, which its file has
// last, after the one of the subgraph's that each goes with.
const besideOwners = (
  inputs: ReadonlyArray<EditorWorkflow.InputSlot>,
  shared: ReadonlyArray<string>
): ReadonlyArray<EditorWorkflow.InputSlot> => {
  const [first, own] = Array.splitAt(inputs, shared.length)
  return Array.isReadonlyArrayNonEmpty(own)
    ? Array.flatMap(first, (input) => [input, ...Array.filter(own, ({ name }) => isUnder(name, input.name))])
    : first
}

/**
 * A node's inputs in the editor's order: those of its class, then the rest of
 * what the file has, which a node's own script added. The file can lack a
 * socket its class gained since, and always lacks the head of a list that
 * grows. `widgets` are the node's, or none when its class is not known, and
 * then the file says which inputs have one. An instance of a subgraph has only
 * the inputs the file gives it: those of the subgraph, which are `shared`, and
 * what comes with them there.
 */
export const inputsOf = (
  node: EditorWorkflow.Node,
  spec: Option.Option<NodeSpec.NodeSpec>,
  shared: ReadonlyArray<string>,
  widgets: Option.Option<Readonly<Record<string, unknown>>>
): ReadonlyArray<Input> => {
  const saved = Array.isReadonlyArrayNonEmpty(shared) ? besideOwners(node.inputs ?? [], shared) : (node.inputs ?? [])
  const savedAs = (name: string) => Array.findFirst(saved, (input) => input.name === name)
  const linkedAs = (name: string) => Option.filter(savedAs(name), ({ link }) => Predicate.isNotNullish(link))
  const lists = Array.map(
    Array.filter(saved, ({ type }) => type === listType),
    ({ name }) => name
  )
  // What comes with an input of a subgraph on its node, the editor makes anew,
  // and calls by its own name: `image0` for `pictures.image0`.
  const calledBy = (name: string): string =>
    Array.isReadonlyArrayNonEmpty(shared) && !Array.contains(shared, name)
      ? Array.lastNonEmpty(String.split(name, "."))
      : name
  const hasWidget = (name: string): boolean => Option.exists(widgets, (values) => Record.has(values, name))
  const read = (input: EditorWorkflow.InputSlot, slot: Option.Option<NodeSpec.InputSlot>): Input => ({
    saved: Option.some(input),
    slot: {
      name: input.name,
      label: labelOf(calledBy(input.name), Option.some(input), slot),
      type: typeText(input.type),
      shape: Option.match(slot, {
        onNone: () => savedShape(input),
        onSome: ({ required }): SlotShape => (required ? "Circle" : "Ring")
      }),
      linked: Predicate.isNotNullish(input.link),
      widget: Option.isSome(widgets)
        ? Option.liftPredicate(input.name, (name) => hasWidget(name))
        : Option.map(decodeWidgetName(input.widget), ({ name }) => name),
      list: Array.contains(lists, input.name)
        ? Option.some("Head")
        : Array.some(lists, (list) => isUnder(input.name, list))
          ? Option.some("Item")
          : Option.none(),
      advanced: isAdvanced(slot)
    }
  })
  const gained = (slot: NodeSpec.InputSlot): Input => ({
    saved: Option.none(),
    slot: {
      name: slot.name,
      label: labelOf(slot.name, Option.none(), Option.some(slot)),
      type: NodeSpec.socketType(slot),
      shape: slot.required ? "Circle" : "Ring",
      linked: false,
      widget: Option.liftPredicate(slot.name, (name) => hasWidget(name)),
      list: Option.none(),
      advanced: isAdvanced(Option.some(slot))
    }
  })
  const shown = (slot: NodeSpec.InputSlot): Input =>
    Option.match(savedAs(slot.name), { onNone: () => gained(slot), onSome: (input) => read(input, Option.some(slot)) })
  const declared = chosenInputs(
    Option.match(spec, { onNone: () => [], onSome: ({ inputs }) => inputs }),
    (name) => Option.getOrUndefined(Option.flatMap(widgets, (values) => Record.get(values, name))),
    // What feeds a choice can have what comes with it.
    (name) =>
      Option.isNone(linkedAs(name)) ||
      Array.some(saved, (input) => isUnder(input.name, name) && Predicate.isNotNullish(input.link))
  )
  const own = Array.flatMap(declared, (slot): ReadonlyArray<Input> => {
    if (NodeSpec.InputSpec.guards.Autogrow(slot.spec)) {
      const head = linkedAs(slot.name)
      if (Option.isSome(head)) {
        return [read(head.value, Option.some(slot))]
      }
      const [first, others] = grown(slot, slot.spec.min, (name) => savedAs(name))
      const items = Array.map(first, (item): Input => {
        const input = shown(item)
        return { ...input, slot: { ...input.slot, list: Option.some("Item") } }
      })
      const trimmed = Array.some(others, ({ name }) => Option.isSome(savedAs(name)))
      return [{ saved: Option.none(), slot: headOf(slot), trimmed }, ...items]
    }
    const isDrawn = hasWidget(slot.name) || (isSocket(slot) && !isDrawnByEditor(slot))
    return isDrawn || Option.isSome(savedAs(slot.name)) ? [shown(slot)] : []
  })
  // An input of an option or a list that is there no more goes with it, unless
  // a link still ends at it.
  const isPart = (name: string): boolean => Array.some(declared, (slot) => isUnder(name, slot.name))
  const rest = Array.filter(
    saved,
    ({ link, name }) =>
      !Array.some(own, ({ slot }) => slot.name === name) && (Predicate.isNotNullish(link) || !isPart(name))
  )
  return [...own, ...Array.map(rest, (input) => read(input, Option.none()))]
}

const isAdvanced = (slot: Option.Option<NodeSpec.InputSlot>): boolean =>
  Option.exists(slot, ({ display }) => display?.advanced === true)

/** The outputs of a node: as many as its class and its file have. */
export const outputsOf = (node: EditorWorkflow.Node, spec: Option.Option<NodeSpec.NodeSpec>): ReadonlyArray<Slot> => {
  const saved = node.outputs ?? []
  // A Reroute says the type of what runs through it only when it was asked to.
  const isNameless = node.type === "Reroute" && !showsType(node.properties)
  const declared = Option.match(spec, { onNone: () => [], onSome: ({ outputs }) => outputs })
  const count = Math.max(saved.length, declared.length)
  return Array.map(count === 0 ? [] : Array.range(0, count - 1), (index): Slot => {
    const output = Array.get(saved, index)
    const known = Array.get(declared, index)
    const name = Option.getOrElse(
      Option.orElse(
        Option.map(known, (each) => each.name),
        () => Option.map(output, (each) => each.name)
      ),
      () => ""
    )
    return {
      name,
      label: isNameless
        ? ""
        : Option.firstSomeOf([
            Option.flatMap(output, (each) => textField(each, "label")),
            Option.isSome(known) ? Option.none() : Option.flatMap(output, (each) => textField(each, "localized_name"))
          ]).pipe(Option.getOrElse(() => name)),
      // The type of a MatchType output is that of what is linked to its
      // node, which the file has.
      type: Option.match(output, {
        onSome: (each) => typeText(each.type),
        onNone: () => Option.match(known, { onNone: () => "*", onSome: (each) => each.type })
      }),
      shape: Option.match(known, {
        onSome: ({ isList }): SlotShape => (isList ? "Grid" : "Circle"),
        onNone: () => Option.match(output, { onNone: (): SlotShape => "Circle", onSome: (each) => savedShape(each) })
      }),
      linked: Option.exists(output, ({ links }) => Array.isReadonlyArrayNonEmpty(links ?? [])),
      widget: Option.none(),
      list: Option.none(),
      advanced: false
    }
  })
}

/** How large a Reroute is: the editor makes it as wide as what it says needs, whatever its file has. */
export const rerouteSize = (outputs: ReadonlyArray<Slot>): Point => ({
  x: largest(outputs, 75, ({ label }) => (label === "" ? 0 : String.length(label) * 8.4 + 40)),
  y: 26
})

/** The sockets of a panel, one for each input or output of the subgraph. */
export const panelSlots = (
  slots: Exclude<EditorWorkflow.Subgraph["inputs"], undefined>,
  linked: ReadonlySet<number>,
  widgets: ReadonlyArray<Widget>
): ReadonlyArray<Slot> => {
  const named = new Set(Array.map(widgets, ({ name }) => name))
  return Array.map(slots, (slot, index) => ({
    name: slot.name,
    label: Option.firstSomeOf([textField(slot, "label"), textField(slot, "localized_name")]).pipe(
      Option.getOrElse(() => slot.name)
    ),
    type: typeText(slot.type),
    shape: "Circle",
    linked: linked.has(index),
    widget: Option.liftPredicate(slot.name, (each) => named.has(each)),
    list: Option.none(),
    advanced: false
  }))
}

/** The sockets of a panel that links are at. */
export const slotsAt = (panel: string, ends: ReadonlyArray<End>): ReadonlySet<number> =>
  new Set(
    Array.map(
      Array.filter(ends, ({ nodeId }) => nodeId === panel),
      ({ slot }) => slot
    )
  )
