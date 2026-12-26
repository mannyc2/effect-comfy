/** The widgets of a node in the order that the editor saves their values in. */
import { Array, Data, Option, Predicate, Record } from "effect"
import { restoredValue } from "../restoredValue.ts"
import * as NodeSpec from "../../NodeSpec.ts"
import { addedWidgets, comboOption, type Drawn, drawnIn, held, Sends, unsent, type Widget } from "./drawnWidgets.ts"

// The input each saved widget value belongs to, or none for the entries the
// prompt never sees, such as a seed's control or a button.
type Entry = Option.Option<NodeSpec.InputSlot>

// `count` entries the prompt never sees.
const unused = (count: number): ReadonlyArray<Entry> => (count > 0 ? Array.replicate(Option.none(), count) : [])

// What the editor starts a widget at: its default, or else the first choice, or
// zero, whatever its range is, or the type's empty value. The editor's own widget
// for a type of its own starts at the default ComfyUI gives it.
const widgetDefault = (slot: NodeSpec.InputSlot): Option.Option<unknown> =>
  NodeSpec.InputSpec.match(slot.spec, {
    Int: ({ default: value }) => Option.some(value ?? 0),
    Float: ({ default: value }) => Option.some(value ?? 0),
    String: ({ default: value }) => Option.some(value ?? ""),
    Boolean: ({ default: value }) => Option.some(value ?? false),
    // A MultiCombo starts with nothing chosen, whatever its default.
    Combo: ({ default: value, multiselect, options }) =>
      multiselect === true ? Option.some([]) : Option.fromNullishOr(value ?? options[0]),
    DynamicCombo: ({ options }) => Option.map(Array.head(options), (option) => option.key),
    DynamicGroup: ({ min }) => Option.some(min),
    Autogrow: () => Option.none(),
    Dynamic: () => Option.none(),
    Link: ({ default: value }) => Option.fromUndefinedOr(value),
    Opaque: () => Option.none()
  })

export type Saved = Data.TaggedEnum<{
  ByPosition: { readonly values: ReadonlyArray<unknown> }
  ByName: { readonly values: Readonly<Record<string, unknown>> }
}>

export const Saved = Data.taggedEnum<Saved>()

// The value saved for the widget `name` at position `index`.
export const savedValue = (saved: Saved, index: number, name: string): Option.Option<unknown> =>
  Saved.$match(saved, {
    ByPosition: ({ values }) => Array.get(values, index),
    ByName: ({ values }) => Record.get(values, name)
  })

// The value the widget of input `slot`, at position `index`, starts at: the
// one saved for it, or else its default.
export const valueAt = (saved: Saved, index: number, slot: NodeSpec.InputSlot): Option.Option<unknown> =>
  Option.orElse(
    Option.map(savedValue(saved, index, slot.name), (value) => restoredValue(slot, value)),
    () => widgetDefault(slot)
  )

// A widget the editor draws, in the order it saves their values: an input's
// (`slot`), or, with a `name` alone, one that its extensions add after the
// class's inputs, such as an upload button, or that stays of an option. The
// editor builds a node with most of them, and makes those of the option it
// holds and of its rows as it reads its values.
export interface Placed {
  readonly name: string
  readonly slot: Option.Option<NodeSpec.InputSlot>
  readonly drawn: Drawn
  readonly made: "Built" | "InOption" | "InRow"
}

/**
 * A node as the editor builds it for the values it holds: `inputs`, its
 * class's, each followed by those its DynamicCombo option or DynamicGroup rows
 * add, and `widgets`, whose values it saves, in order. `entries` is the
 * input each saved value belongs to.
 */
export interface Layout {
  readonly inputs: ReadonlyArray<NodeSpec.InputSlot>
  readonly widgets: ReadonlyArray<Placed>
  readonly entries: ReadonlyArray<Entry>
}

export const entriesOf = ({ drawn, slot }: Placed): ReadonlyArray<Entry> =>
  Sends.$is("Held")(drawn.sends) && Option.isSome(slot)
    ? [slot, ...unused(drawn.saves.length - 1)]
    : unused(drawn.saves.length)

// What stays of an option that a DynamicCombo held before, such as the one it
// starts with. The editor makes a node with that option, and when it reads the
// value it swaps the widgets named under the input (`format.codec`). It leaves
// those beside them, which have names of their own: a "control after generate"
// choice, a choice list's filter, a bounding box's fields. The prompt never sees
// them, but each takes a saved value, before the next input's
// (ComfyUI_frontend 1.61.13).
export const leftBehind = (
  drawn: (slot: NodeSpec.InputSlot) => Option.Option<Drawn>,
  slot: NodeSpec.InputSlot,
  before: Option.Option<unknown> = widgetDefault(slot)
): ReadonlyArray<Placed> =>
  NodeSpec.InputSpec.guards.DynamicCombo(slot.spec)
    ? Array.flatMap(NodeSpec.expandedInputs(slot, Option.getOrUndefined(before)), (input) => {
        const beside = Option.match(drawn(input), {
          onNone: () => [],
          onSome: ({ saves, sends }) => (Sends.$is("Held")(sends) ? Array.drop(saves, 1) : [])
        })
        return [
          // No input can have such a name: this one holds a value of its own.
          ...Array.map(beside, (fill, index): Placed => ({
            name: `${input.name}.${index}`,
            slot: Option.none(),
            drawn: unsent(fill),
            made: "Built"
          })),
          ...leftBehind(drawn, input)
        ]
      })
    : []

// The inputs `slots` stand for, and the widgets they draw, from position
// `start`. A DynamicCombo's value is followed by the widgets of the option it
// holds, named under it (`format.codec`), and what stays of the one it starts
// with, and a DynamicGroup's count by those of its rows (`loras.0.strength`),
// so the layout depends on the values.
export const placeInputs = (
  drawn: (slot: NodeSpec.InputSlot) => Option.Option<Drawn>,
  slots: ReadonlyArray<NodeSpec.InputSlot>,
  saved: Saved,
  start: number,
  made: Placed["made"]
): Pick<Layout, "inputs" | "widgets"> => {
  const [, placed] = Array.mapAccum(slots, start, (at, slot) => {
    const own = Option.match(drawn(slot), {
      onNone: (): ReadonlyArray<Placed> => [],
      onSome: (each) => [{ name: slot.name, slot: Option.some(slot), drawn: each, made }]
    })
    const saves = Array.reduce(own, 0, (count, widget) => count + widget.drawn.saves.length)
    const chosen =
      saves > 0
        ? Option.match(valueAt(saved, at, slot), {
            onNone: () => [],
            onSome: (value) => NodeSpec.expandedInputs(slot, value)
          })
        : []
    const within = NodeSpec.InputSpec.guards.DynamicGroup(slot.spec) ? "InRow" : "InOption"
    const nested = placeInputs(drawn, chosen, saved, at + saves, within)
    const widgets = [...own, ...nested.widgets, ...leftBehind(drawn, slot)]
    const next = at + Array.reduce(widgets, 0, (count, widget) => count + widget.drawn.saves.length)
    return [next, { inputs: [slot, ...nested.inputs], widgets }] as const
  })
  return {
    inputs: Array.flatMap(placed, ({ inputs }) => inputs),
    widgets: Array.flatMap(placed, ({ widgets }) => widgets)
  }
}

// The options of a CustomCombo, saved from position `start` on. As the editor
// loads the node, its extension adds an option each time the last one is
// given a value, so they run to the first empty one, or else end with a new
// empty one.
const comboOptions = (saved: Saved, start: number): ReadonlyArray<Placed> => {
  let count = 0
  while (
    Option.exists(savedValue(saved, start + count, comboOption(count).name), (value) => Predicate.isTruthy(value))
  ) {
    count++
  }
  return Array.makeBy(count + 1, (index): Placed => {
    const slot = comboOption(index)
    return { name: slot.name, slot: Option.some(slot), drawn: held(), made: "Built" }
  })
}

// A node of class `spec` as the editor builds it: its inputs' widgets, then
// those it adds after them.
export const widgetLayout = (spec: NodeSpec.NodeSpec, saved: Saved): Layout => {
  const own = placeInputs(drawnIn(spec), spec.inputs, saved, 0, "Built")
  const placed = [
    ...own.widgets,
    ...Array.map(addedWidgets(spec), ([name, drawn]): Placed => ({ name, slot: Option.none(), drawn, made: "Built" }))
  ]
  const before = Array.flatMap(placed, (widget) => entriesOf(widget))
  const widgets = spec.classType === "CustomCombo" ? [...placed, ...comboOptions(saved, before.length)] : placed
  return { inputs: own.inputs, widgets, entries: Array.flatMap(widgets, (widget) => entriesOf(widget)) }
}

// Each widget of the layout with the value it starts at, or none when it has
// neither a saved value nor a default.
export const widgetsOf = ({ entries }: Layout, saved: Saved): ReadonlyArray<Option.Option<Widget>> =>
  Array.getSomes(
    Array.map(entries, (entry, index) =>
      Option.map(entry, (slot) => Option.map(valueAt(saved, index, slot), (value): Widget => [slot, value]))
    )
  )
