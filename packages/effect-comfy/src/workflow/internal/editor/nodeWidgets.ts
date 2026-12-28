/** The values that a node saved, each with the widget it belongs to. */
import { Array, Effect, Option, Predicate, Record, Result, Schema, String } from "effect"
import * as EditorInputs from "../../../internal/editorInputs.ts"
import * as NodeSpec from "../../NodeSpec.ts"
import { addedWidgets, type Drawn, drawnIn, Fill, filled, type Widget } from "./drawnWidgets.ts"
import { type InputSlot, type Node } from "./model.ts"
import { decodeLabel, isUnder, renamed, widgetOf } from "./opening.ts"
import { WorkflowProblem } from "../../WorkflowProblem.ts"
import { isList, NamedValuesRestore, type VirtualNode, VirtualNodes } from "./virtualNodes.ts"
import { type Layout, type Placed, Saved, savedValue, valueAt, widgetLayout, widgetsOf } from "./widgetLayout.ts"

// The values of an object that holds a list: an entry for each index below its
// `length`, and nothing else. One keyed by widget name can have a `length`
// too, a video's frame count, and a count it does not hold values for is
// not read, so it allocates nothing.
const listLike = (values: Readonly<Record<string, unknown>>): Option.Option<ReadonlyArray<unknown>> => {
  const count = Record.size(values) - 1
  if (!Option.exists(Record.get(values, "length"), (length) => length === count)) {
    return Option.none()
  }
  return count === 0 ? Option.some([]) : Option.all(Array.makeBy(count, (index) => Record.get(values, `${index}`)))
}

// The saved values in order, or else the object that keys them by widget
// name, as VideoHelperSuite's nodes save theirs.
export const positional = (
  values: Node["widgets_values"]
): Result.Result<ReadonlyArray<unknown>, Readonly<Record<string, unknown>>> => {
  if (values === undefined) {
    return Result.succeed([])
  }
  if (isList(values)) {
    return Result.succeed(values)
  }
  return Option.match(listLike(values), {
    onNone: () => Result.fail(values),
    onSome: (list) => Result.succeed(list)
  })
}

// A class ComfyUI ships, whose widgets the editor draws itself: those of a
// custom node's class can come from the custom node's own script.
export const shipsWithComfyUI = (spec: NodeSpec.NodeSpec) =>
  spec.module === "nodes" || String.startsWith(spec.module, "comfy_")

// The values a node saved, and the widgets its class draws for them.
export interface Read {
  readonly saved: Saved
  readonly layout: Layout
}

export const readAs = (spec: NodeSpec.NodeSpec, saved: Saved): Read => ({ saved, layout: widgetLayout(spec, saved) })

// A mark for each value that a widget saves.
const keptOf = ({ saves }: Drawn): ReadonlyArray<boolean> => Array.map(saves, () => true)

// The values that a node of class `spec` saved by position, without the empty
// places that editors before 1.16 kept among them for inputs which their class
// makes sockets (`forceInput`). Their number tells: one for each such input and
// each entry of the widgets (`migrateWidgetsValues` in litegraphUtil.ts,
// ComfyUI_frontend 1.61.13). A class whose widgets depend on their values is
// newer than those editors.
export const withoutForced = (spec: NodeSpec.NodeSpec, values: ReadonlyArray<unknown>): ReadonlyArray<unknown> => {
  const drawn = drawnIn(spec)
  const kept = [
    ...Array.flatMap(spec.inputs, (slot) =>
      slot.forceInput ? [false] : Array.flatMap(Array.fromOption(drawn(slot)), (widget) => keptOf(widget))
    ),
    ...Array.flatMap(addedWidgets(spec), ([, widget]) => keptOf(widget))
  ]
  const isNewer = Array.some(spec.inputs, (slot) =>
    NodeSpec.InputSpec.isAnyOf(["DynamicCombo", "DynamicGroup"])(slot.spec)
  )
  return kept.length === values.length && !isNewer ? Array.filter(values, (_, index) => kept[index] === true) : values
}

// What a custom node that shows the texts it is given saves of them: one for each, in a widget that its script adds
// (`ShowText`). Its class has no widget that they could belong to, and the node sends none of them.
const isShown = Schema.is(Schema.Union([Schema.String, Schema.Array(Schema.String), Schema.Null]))

const showsTexts = (spec: NodeSpec.NodeSpec, layout: Layout): boolean =>
  Array.isReadonlyArrayEmpty(layout.entries) &&
  (spec.outputNode || Array.some(spec.inputs, ({ forceInput }) => forceInput))

// The editor assigns saved values to widgets by position, so a widget the
// save has no value for, such as an input the class gained since, starts at
// its default; and it skips saved values past its widgets, such as those of
// widgets an older editor drew. For a custom node's class, those are only
// taken as the editor's own when empty (`null`), as for a display widget its
// script adds, or a text that the node showed: any other is of a widget the
// converter does not know, which can come before others and move their values,
// or be sent.
// With `restoreNamed`, the values a node saved by name come first; without,
// they are used only when the positions do not fit the class.
export const readWidgets = (
  node: Node,
  id: string,
  spec: NodeSpec.NodeSpec,
  restoreNamed: boolean
): Result.Result<Read, WorkflowProblem> => {
  const named = node.widgets_values_named
  // An editor that leaves an option to what chooses it saves names, and no
  // positions for the option.
  if (named !== undefined && (restoreNamed || Array.some(spec.inputs, (slot) => leaves(node, slot)))) {
    return Result.succeed(readAs(spec, Saved.ByName({ values: named })))
  }
  return Result.match(positional(node.widgets_values), {
    onFailure: (keyed) => Result.succeed(readAs(spec, Saved.ByName({ values: named ?? keyed }))),
    onSuccess: (list) => {
      const values = withoutForced(spec, list)
      const read = readAs(spec, Saved.ByPosition({ values }))
      const past = Array.drop(values, read.layout.entries.length)
      if (
        Array.every(widgetsOf(read.layout, read.saved), (widget) => Option.isSome(widget)) &&
        (shipsWithComfyUI(spec) ||
          Array.every(past, (value) => value === null || (showsTexts(spec, read.layout) && isShown(value))))
      ) {
        return Result.succeed(read)
      }
      return named === undefined
        ? Result.fail(
            WorkflowProblem.cases.WidgetsMismatch.make({
              nodeId: id,
              classType: spec.classType,
              expected: read.layout.entries.length,
              actual: values.length
            })
          )
        : Result.succeed(readAs(spec, Saved.ByName({ values: named })))
    }
  })
}

// The widgets of a node with the values they start at. One it has no value
// for starts at its default, or is left out when it has none.
export const widgetValues = (
  node: Node,
  id: string,
  spec: NodeSpec.NodeSpec,
  restoreNamed: boolean
): Result.Result<ReadonlyArray<Widget>, WorkflowProblem> =>
  Result.map(readWidgets(node, id, spec, restoreNamed), ({ layout, saved }) => Array.getSomes(widgetsOf(layout, saved)))

/**
 * A widget the editor shows on a node.
 *
 * - `name`: what the editor calls it: the name of the input it sets, but for
 *   the widgets the editor adds, such as `control_after_generate` after a seed
 *   or `upload` for an upload button. A node can have several of one name,
 *   which `widgets_values_named` numbers (`control_after_generate#1`).
 * - `value`: the value it holds, the one the node saved or else its default;
 *   none when it has neither.
 * - `node`: the node that has it. A subgraph instance shows widgets of the
 *   nodes inside, but a DynamicCombo it shows is its own, and so is what comes
 *   with the option it holds.
 * - `input`: the input of that node it sets, none for a widget the editor adds.
 *   That of a CustomCombo's choice has the options that its node was given.
 * - `label`: what the workflow calls it, when someone renamed it there. The
 *   editor otherwise shows the label its class gives (`InputSlot.display`),
 *   or else its name.
 * - `control`: what the editor does to its value after each run, for one with
 *   a "control after generate". A subgraph instance shows no widget for the
 *   control itself, so this is the only place that says what its seeds do.
 *
 * @since 0.0.5
 * @category widgets
 */
export interface NodeWidget {
  readonly name: string
  readonly node: Node
  readonly value: Option.Option<unknown>
  readonly input: Option.Option<NodeSpec.InputSlot>
  readonly label: Option.Option<string>
  readonly control: Option.Option<string>
}

const controlName = "control_after_generate"

// Gives each name out once: as it is, or else with the first number that is
// free after `mark` (`seed_1`, `seed_2`, ...).
export const numbering = (mark: string, names: ReadonlyArray<string> = []) => {
  const taken = new Set(names)
  const counts = new Map<string, number>()
  return (name: string): string => {
    let count = counts.get(name) ?? 0
    let free = count === 0 ? name : `${name}${mark}${count}`
    while (taken.has(free)) {
      count++
      free = `${name}${mark}${count}`
    }
    counts.set(name, count)
    taken.add(free)
    return free
  }
}

// What the editor calls the widget that saves this entry of an input's.
const calledIn = (fill: Fill, input: string): string =>
  Fill.$match(fill, {
    Holding: () => input,
    Always: ({ name }) => name ?? input,
    Control: () => controlName,
    BoxField: ({ field }) => field
  })

// The names that `widgets_values_named` has for the entries of each widget. The
// editor numbers those after the first of one name in the order it makes them:
// first all it builds the node with, then those of the options the node holds.
// In a row, it numbers those beside an input under it (`loras.0.seed.0`).
export const savedNames = (widgets: ReadonlyArray<Placed>): ReadonlyMap<Placed, ReadonlyArray<string>> => {
  const numbered = numbering("#")
  const [built, later] = Array.partition(widgets, (widget) =>
    widget.made === "InOption" ? Result.fail(widget) : Result.succeed(widget)
  )
  return new Map(
    Array.map([...built, ...later], (widget) => [
      widget,
      Array.map(widget.drawn.saves, (fill, index) =>
        widget.made === "InRow" && index > 0 ? `${widget.name}.${index - 1}` : numbered(calledIn(fill, widget.name))
      )
    ])
  )
}

// What one widget saves: for each entry, what the editor calls its widget, the
// name it is saved under, and the value saved there or else what it starts with.
interface SavedEntry {
  readonly holds: boolean
  readonly called: string
  readonly savedAs: string
  readonly value: Option.Option<unknown>
}

// The entries of each widget of a node, in the order it saves them.
export const savedEntries = ({ layout, saved }: Read): ReadonlyArray<readonly [Placed, ReadonlyArray<SavedEntry>]> => {
  const names = savedNames(layout.widgets)
  const [, entries] = Array.mapAccum(layout.widgets, 0, (start, placed) => {
    const { drawn, name, slot } = placed
    const holds = Option.match(slot, {
      onNone: () => savedValue(saved, start, name),
      onSome: (each) => valueAt(saved, start, each)
    })
    const own = Array.map(Array.zip(drawn.saves, names.get(placed) ?? []), ([fill, savedAs], index): SavedEntry => ({
      holds: Fill.$is("Holding")(fill),
      called: calledIn(fill, name),
      savedAs,
      value: Fill.$is("Holding")(fill)
        ? holds
        : Option.orElse(savedValue(saved, start + index, savedAs), () =>
            Option.some(filled(fill, Option.getOrUndefined(holds), startsIn(slot)))
          )
    }))
    return [start + drawn.saves.length, [placed, own] as const] as const
  })
  return entries
}

// The widgets of a node: one for each value it saves, and one for each that
// saves none, such as an audio player.
const namedWidgets = (node: Node, read: Read): ReadonlyArray<NodeWidget> => {
  const widgets = Array.map(savedEntries(read), ([{ name, slot }, saved]) => {
    const widget = (called: string, value: Option.Option<unknown>): NodeWidget => ({
      name: called,
      node,
      value,
      input: called === name ? slot : Option.none(),
      label: Option.none(),
      control: Option.none()
    })
    const entries = Array.map(saved, ({ called, value }) => widget(called, value))
    const control = Option.filter(
      Option.flatMap(
        Array.findFirst(entries, (entry) => entry.name === controlName),
        ({ value }) => value
      ),
      (value) => Predicate.isString(value)
    )
    return Array.isReadonlyArrayNonEmpty(entries)
      ? Array.map(entries, (entry) => (Option.isSome(entry.input) ? { ...entry, control } : entry))
      : [widget(name, Option.none())]
  })
  return node.type === "CustomCombo" ? withOwnOptions(Array.flatten(widgets)) : Array.flatten(widgets)
}

// The widgets of a CustomCombo. Its class has no options for its choice: they
// are what its other widgets hold (`customWidgets.ts`).
const withOwnOptions = (widgets: ReadonlyArray<NodeWidget>): ReadonlyArray<NodeWidget> => {
  const options = Array.getSomes(
    Array.map(widgets, ({ name, value }) =>
      EditorInputs.isCustomComboOption(name) ? Option.flatMap(value, (option) => decodeLabel(option)) : Option.none()
    )
  )
  return Array.map(widgets, (widget) => ({
    ...widget,
    input: Option.map(widget.input, (slot) =>
      NodeSpec.InputSpec.guards.Combo(slot.spec) ? { ...slot, spec: { ...slot.spec, options } } : slot
    )
  }))
}

// The mode the "control after generate" widget of an input starts in.
const startsIn = (slot: Option.Option<NodeSpec.InputSlot>): NodeSpec.ControlMode =>
  Option.getOrElse(
    Option.flatMap(slot, ({ spec }) =>
      NodeSpec.InputSpec.guards.Int(spec) ? Option.fromUndefinedOr(spec.controlMode) : Option.none()
    ),
    () => "randomize"
  )

// What decides which widgets a node has and the values they hold.
export interface Reading {
  readonly specs: Readonly<Record<string, NodeSpec.NodeSpec>>
  readonly virtual: Readonly<Record<string, VirtualNode>>
  // `NamedValuesRestore`.
  readonly restoreNamed: boolean
}

export const readingWith = Effect.fnUntraced(function* (
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<Reading> {
  return { specs, virtual: yield* VirtualNodes, restoreNamed: yield* NamedValuesRestore }
})

// The class of a node, when it is known and not the editor's own.
export const classOf = ({ type }: Node, { specs, virtual }: Reading): Option.Option<NodeSpec.NodeSpec> =>
  Record.has(virtual, type) ? Option.none() : Record.get(specs, type)

// A node, other than a subgraph's, whose class is known and fits the values it
// saved.
export const readOn = (node: Node, reading: Reading): Option.Option<Read> =>
  Option.flatMap(classOf(node, reading), (spec) =>
    Result.getSuccess(readWidgets(node, `${node.id}`, spec, reading.restoreNamed))
  )

// The widgets of such a node.
export const widgetsOn = (node: Node, reading: Reading): Option.Option<ReadonlyArray<NodeWidget>> =>
  Option.map(readOn(node, reading), (read) => shownWidgets(node, read))

export const isLinked = ({ link }: InputSlot): boolean => Predicate.isNotNullish(link)

// The kinds of input that a subgraph's node can have in the place of a node in
// the subgraph.
export const isUnfolding = NodeSpec.InputSpec.isAnyOf(["DynamicCombo", "Autogrow"])

// Whether a node leaves what comes with one of its inputs to what feeds that: a
// DynamicCombo whose choice is linked has no inputs of its option, unless one of
// them is linked too, and a list that is linked has no items.
export const leaves = ({ inputs = [] }: Node, { name, spec }: NodeSpec.InputSlot): boolean =>
  isUnfolding(spec) &&
  Array.some(inputs, (input) => input.name === name && isLinked(input)) &&
  (NodeSpec.InputSpec.guards.Autogrow(spec) ||
    !Array.some(inputs, (input) => isUnder(input.name, name) && isLinked(input)))

// The widgets of a node, but for those of an option that it leaves to what
// chooses it. Those that stay beside them set no input, such as a "control after
// generate".
export const shownWidgets = (node: Node, read: Read): ReadonlyArray<NodeWidget> => {
  const left = Array.filter(read.layout.inputs, (slot) => leaves(node, slot))
  return Array.map(
    Array.filter(
      namedWidgets(node, read),
      ({ input, name }) => Option.isNone(input) || !Array.some(left, (slot) => isUnder(name, slot.name))
    ),
    (widget) => ({ ...widget, label: renamed(node.inputs, widget.name) })
  )
}

// A node without the inputs that the editor takes off it once it has opened a
// file: those of an option that a DynamicCombo does not hold, those that it
// leaves to what feeds it, and those that are beside a widget, by what they say,
// which the node does not have (`Comfy.WidgetInputs`). The script of a custom
// node can make widgets that its class does not tell of, so such an input stays
// there, unless it is of a DynamicGroup's row. Of several in a row the editor
// overlooks every second, which is not done here.
export const withoutGone = (reading: Reading, node: Node): Node => {
  const spec = classOf(node, reading)
  const declared = new Set(Array.map(Option.isSome(spec) ? spec.value.inputs : [], ({ name }) => name))
  const saved = node.inputs ?? []
  if (Option.isNone(spec) || Array.every(saved, ({ name }) => declared.has(name))) {
    return node
  }
  return Option.match(readOn(node, reading), {
    onNone: () => node,
    onSome: (read) => {
      const { inputs } = read.layout
      const names = new Set(Array.map(inputs, ({ name }) => name))
      const widgetNames = new Set(Array.map(namedWidgets(node, read), ({ name }) => name))
      const left = Array.filter(inputs, (slot) => leaves(node, slot))
      const isGone = (input: InputSlot): boolean => {
        if (Array.some(left, (slot) => isUnder(input.name, slot.name))) {
          return true
        }
        const lacksWidget = Option.exists(widgetOf(input), (name) => !widgetNames.has(name))
        // The innermost comes last.
        const within = Array.findLast(inputs, (slot) => isUnder(input.name, slot.name))
        return (
          !names.has(input.name) &&
          Option.match(within, {
            onNone: () => lacksWidget && shipsWithComfyUI(spec.value),
            onSome: (slot) =>
              NodeSpec.InputSpec.guards.DynamicCombo(slot.spec) ||
              (lacksWidget && NodeSpec.InputSpec.guards.DynamicGroup(slot.spec))
          })
        )
      }
      return { ...node, inputs: Array.filter(saved, (input) => declared.has(input.name) || !isGone(input)) }
    }
  })
}
