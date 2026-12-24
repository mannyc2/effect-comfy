/**
 * The widgets that the nodes of a workflow show: those of their classes with
 * the values their file has, and those that the editor adds.
 */
import { Array, Option, Predicate, Record, Result, Schema, String } from "effect"
import type * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"
import * as NodeSpec from "../../workflow/NodeSpec.ts"
import type { End, Widget, WidgetKind as Kind } from "../WorkflowView.ts"
import { addedKinds, asText, controlLabel, guessedKind, inputKind, placeholderOf, WidgetKind } from "./kinds.ts"
import { lookup } from "./lists.ts"
import { decodeWidgetName, type SavedLink, typeText } from "./saved.ts"
import { type Input, isUnder, labelOf, listType } from "./slots.ts"

const controlModes: ReadonlyArray<string> = ["fixed", "increment", "decrement", "randomize", "increment-wrap"]

const isValues = Schema.is(Schema.Array(Schema.Unknown))

// Says on each widget what the control after it does.
const controlled = (widgets: ReadonlyArray<Widget>): ReadonlyArray<Widget> =>
  Array.map(widgets, (widget, index) => ({
    ...widget,
    control: Option.flatMap(Array.get(widgets, index + 1), ({ kind }) =>
      WidgetKind.$is("Control")(kind) ? Option.some(kind.mode) : Option.none()
    )
  }))

// The widgets of a node whose class is not known: those it saved by name, or
// else its values in order, beside the names of the inputs that have a widget.
const guessWidgets = (node: EditorWorkflow.Node): ReadonlyArray<Widget> => {
  const inputs = Array.filter(node.inputs ?? [], (input) => Option.isSome(decodeWidgetName(input.widget)))
  const inputOf = lookup(Array.map(inputs, (input) => [input.name, input] as const))
  const widget = (name: string, value: unknown): Widget => {
    const input = inputOf(name)
    return {
      name,
      label: name === "control_after_generate" ? controlLabel : labelOf(name, input, Option.none()),
      linked: Option.exists(input, ({ link }) => Predicate.isNotNullish(link)),
      promoted: false,
      advanced: false,
      control: Option.none(),
      height: Option.none(),
      kind:
        name === "control_after_generate"
          ? WidgetKind.Control({ mode: asText(value) })
          : guessedKind(typeText(Option.getOrUndefined(input)?.type), value)
    }
  }
  if (node.widgets_values_named !== undefined) {
    return Array.map(Record.toEntries(node.widgets_values_named), ([name, value]) => widget(name, value))
  }
  const values = node.widgets_values
  if (values !== undefined && !isValues(values)) {
    return Array.map(Record.toEntries(values), ([name, value]) => widget(name, value))
  }
  const [, widgets] = Array.mapAccum(values ?? [], { at: 0, number: false }, (state, value) => {
    const isControl = state.number && Predicate.isString(value) && Array.contains(controlModes, value)
    const name = isControl
      ? "control_after_generate"
      : Option.match(Array.get(inputs, state.at), { onNone: () => "", onSome: (input) => input.name })
    return [{ at: state.at + (isControl ? 0 : 1), number: Predicate.isNumber(value) }, widget(name, value)] as const
  })
  // What a class's own script draws can save a value with nothing to show here,
  // such as an object.
  return Array.filter(widgets, ({ kind, name }) => name !== "" || !isBlank(kind))
}

const isBlank = (kind: Kind): boolean => WidgetKind.$is("Choice")(kind) && kind.text === ""

/** A widget with nothing to say but its kind. */
export const plain = (name: string, label: string, kind: Kind): Widget => ({
  name,
  label,
  linked: false,
  promoted: false,
  advanced: false,
  control: Option.none(),
  height: Option.none(),
  kind
})

// The widgets the editor puts on some of ComfyUI's own classes to show a
// result, play a file or take a picture, and the widget they come before. The
// others come last.
type Shown = (values: Readonly<Record<string, unknown>>) => ReadonlyArray<Widget>
const player = (plays: "File" | "Nothing") => [plain("audioUI", "", WidgetKind.Player({ plays }))]
const result: Shown = () => player("Nothing")
const text: Shown = () => [
  plain("preview_text", "", WidgetKind.Output()),
  plain(
    "preview_mode",
    "preview_mode",
    WidgetKind.Toggle({ on: false, labels: Option.some({ on: "Markdown", off: "Plain text" }) })
  )
]
const shows: Readonly<Record<string, { readonly before?: string; readonly widgets: Shown }>> = {
  LoadAudio: { before: "upload", widgets: ({ audio }) => player(asText(audio) === "" ? "Nothing" : "File") },
  PreviewAny: { widgets: text },
  PreviewAudio: { widgets: result },
  SaveAudio: { widgets: result },
  SaveAudioAdvanced: { widgets: result },
  SaveAudioMP3: { widgets: result },
  SaveAudioOpus: { widgets: result },
  SaveText: { widgets: text },
  WebcamCapture: { widgets: () => [plain("capture", "capture", WidgetKind.Button())] }
}

// Widgets the editor hides although their class does not ask for it.
const hides: Readonly<Record<string, ReadonlyArray<string>>> = {
  BranchNode: ["branch_names"],
  CreateBoundingBoxes: ["last_incoming"],
  CustomCombo: ["index"],
  Painter: ["bg_color"]
}

const isHidden = (classType: string, name: string): boolean =>
  Option.exists(Record.get(hides, classType), (names) => Array.contains(names, name))

// A group of rows: what each of them is called, and how many the class takes.
interface RowGroup {
  readonly name: string
  readonly called: string
  readonly min: number
  readonly max: number
}

const rowGroupOf = ({ display, name, spec }: NodeSpec.InputSlot): Option.Option<RowGroup> =>
  NodeSpec.InputSpec.guards.DynamicGroup(spec)
    ? Option.some({ name, called: display?.row ?? name, min: spec.min, max: spec.max })
    : Option.none()

// The title of the row of a group that a field is in, by the field's own name:
// `LoRA #2` for `loras.1.strength`.
const titleIn = ({ called, name }: RowGroup, inner: string): Option.Option<string> =>
  String.startsWith(inner, `${name}.`)
    ? Option.map(
        Array.head(String.split(String.slice(inner, name.length + 1), ".")),
        (row) => `${called} #${Number(row) + 1}`
      )
    : Option.none()

const rowsOf = (
  { called, max, min, name }: RowGroup,
  fields: ReadonlyArray<readonly [title: string, widget: Widget]>
): Widget => {
  const rows = Record.toEntries(Array.groupBy(fields, ([title]) => title))
  const removable = rows.length > min
  const titled = Array.flatMap(rows, ([title, own], row) => [
    plain(`${name}.${row}`, title, WidgetKind.RowTitle({ removable })),
    ...Array.map(own, ([, widget]) => widget)
  ])
  const add = plain(`${name}.$add`, `Add ${called}`, WidgetKind.AddRow({ enabled: rows.length < max }))
  return plain(name, called, WidgetKind.Rows({ widgets: [...titled, add] }))
}

// The widgets of a node with each group's fields in the group.
const grouped = (groups: ReadonlyArray<RowGroup>, widgets: ReadonlyArray<Widget>): ReadonlyArray<Widget> =>
  Array.reduce(groups, widgets, (all, group) => {
    const [others, fields] = Array.partition(all, (widget) =>
      Option.match(titleIn(group, widget.name), {
        onNone: () => Result.succeed(widget),
        onSome: (title) => Result.fail([title, widget] as const)
      })
    )
    return Array.map(others, (widget) => (widget.name === group.name ? rowsOf(group, fields) : widget))
  })

// What a node shows of the widgets it has, with those its class adds. `shared`
// are the names that a subgraph has for those its node shows.
const ownWidgets = (
  node: EditorWorkflow.Node,
  spec: Option.Option<NodeSpec.NodeSpec>,
  shared: ReadonlyArray<string>,
  widgets: ReadonlyArray<EditorWorkflow.NodeWidget>
): ReadonlyArray<Widget> => {
  const visible = Array.filter(
    widgets,
    ({ input, name }) => !isHidden(node.type, name) && !Option.exists(input, (slot) => slot.display?.hidden === true)
  )
  const groups = Array.getSomes(Array.map(visible, ({ input }) => Option.flatMap(input, (slot) => rowGroupOf(slot))))
  const values = Record.fromEntries(
    Array.map(widgets, ({ name, value }) => [name, Option.getOrUndefined(value)] as const)
  )
  const firstOf = lookup(Array.map(visible, ({ name }, index) => [name, index] as const))
  const fed = new Set(
    Array.map(
      Array.filter(node.inputs ?? [], ({ link }) => Predicate.isNotNullish(link)),
      ({ name }) => name
    )
  )
  const each = Array.map(visible, ({ control, input, label, name, node: owner, value }, index): Widget => {
    const holds = Option.getOrUndefined(value)
    const linked = fed.has(name)
    const promoted = owner.id !== node.id
    return Option.match(input, {
      onNone: () => {
        const added = Option.getOrElse(Record.get(addedKinds, name), () => ({
          label: name,
          kind: (held: unknown) => guessedKind("*", held)
        }))
        return {
          name,
          label: added.label,
          linked,
          promoted,
          advanced: false,
          control,
          height: Option.none(),
          kind: added.kind(holds)
        }
      },
      onSome: (slot) => {
        const isShared = Array.contains(shared, name)
        const called = isShared ? name : (slot.display?.label ?? name)
        // Under the title of its row, a field that was not renamed is called
        // `strength` for `LoRA #2 strength`.
        const short = Option.match(
          Array.findFirst(groups, (group) => titleIn(group, name)),
          { onNone: () => called, onSome: (title) => String.slice(called, title.length + 1) }
        )
        return {
          name,
          label: Option.getOrElse(
            Option.filter(label, (given) => given !== called),
            () => short
          ),
          linked,
          promoted,
          advanced: slot.display?.advanced === true,
          control,
          height: Option.none(),
          kind: inputKind(slot, {
            value: holds,
            values,
            second: Option.exists(firstOf(name), (first) => first < index),
            // The text box of a subgraph says what the subgraph calls it.
            placeholder: isShared ? Option.getOrElse(label, () => name) : placeholderOf(slot, name),
            owner: Option.some({ node: owner, isInner: promoted })
          })
        }
      }
    })
  })
  const own = grouped(groups, each)
  return Option.match(Option.isSome(spec) ? Record.get(shows, node.type) : Option.none(), {
    onNone: () => own,
    onSome: ({ before, widgets: added }) => {
      const [first, rest] = Array.span(own, ({ name }) => name !== before)
      return [...first, ...added(values), ...rest]
    }
  })
}

// The values of a node's widgets in order. The editor reads those it saved by
// name first, as `EditorWorkflow.widgets` does.
const valuesOf = (node: EditorWorkflow.Node, restoreNamed: boolean): ReadonlyArray<unknown> =>
  restoreNamed && node.widgets_values_named !== undefined
    ? Record.values(node.widgets_values_named)
    : isValues(node.widgets_values)
      ? node.widgets_values
      : []

/**
 * Whether the editor makes a node no higher than it has to be when it opens a
 * file, whatever that says (`dynamicWidgets.ts`). It does so to one that it has
 * to change: an option that adds no inputs, one whose inputs go because its
 * choice is linked, a list that is linked and so has no items, or one of which
 * the file has more items than the node shows.
 */
export const isFitted = (
  { id, inputs = [] }: EditorWorkflow.Node,
  widgets: ReadonlyArray<EditorWorkflow.NodeWidget>,
  shown: ReadonlyArray<Input>
): boolean => {
  const linked = Array.map(
    Array.filter(inputs, ({ link }) => Predicate.isNotNullish(link)),
    ({ name, type }) => ({ name, type })
  )
  return (
    Array.some(linked, ({ type }) => type === listType) ||
    Array.some(shown, ({ trimmed }) => trimmed === true) ||
    Array.some(
      widgets,
      ({ input, node, value }) =>
        node.id === id &&
        Option.exists(input, (slot) => {
          if (!NodeSpec.InputSpec.guards.DynamicCombo(slot.spec)) {
            return false
          }
          const isLeft =
            Array.some(linked, ({ name }) => name === slot.name) &&
            !Array.some(linked, ({ name }) => isUnder(name, slot.name))
          const adds = Array.isReadonlyArrayNonEmpty(NodeSpec.expandedInputs(slot, Option.getOrUndefined(value)))
          return isLeft === adds
        })
    )
  )
}

/** Gives the widgets that a node of a workflow shows. `known` are those of every node whose class is known. */
export const widgetsOf = (
  { links, nodes }: { readonly nodes: ReadonlyArray<EditorWorkflow.Node>; readonly links: ReadonlyArray<SavedLink> },
  known: Readonly<Record<string, ReadonlyArray<EditorWorkflow.NodeWidget>>>,
  restoreNamed: boolean
): ((
  node: EditorWorkflow.Node,
  spec: Option.Option<NodeSpec.NodeSpec>,
  shared: ReadonlyArray<string>
) => ReadonlyArray<Widget>) => {
  const nodesById = new Map(Array.map(nodes, (node) => [`${node.id}`, node] as const))

  // The widget that a link goes to, none for one of a class that is not known.
  const widgetAt = ({ nodeId, slot }: End): Option.Option<EditorWorkflow.NodeWidget> =>
    Option.flatMap(Option.fromUndefinedOr(nodesById.get(nodeId)), (target) =>
      Option.flatMap(
        Option.flatMap(Array.get(target.inputs ?? [], slot), (input) => decodeWidgetName(input.widget)),
        ({ name }) =>
          Option.flatMap(Record.get(known, nodeId), (widgets) =>
            Array.findFirst(widgets, (widget) => widget.name === name)
          )
      )
    )

  // What the value of a PrimitiveNode goes to, by the node: the first of its links counts.
  const primitiveTarget = lookup(
    Array.map(
      Array.filter(links, ({ from }) => nodesById.get(from.nodeId)?.type === "PrimitiveNode"),
      ({ from, to }) => [from.nodeId, widgetAt(to)] as const
    )
  )

  // It shows the widget of what it is linked to, with that one's value where the
  // file has none for it, and a control for any number or choice. With no link
  // it shows nothing.
  const primitiveWidgets = (node: EditorWorkflow.Node, target: Option.Option<EditorWorkflow.NodeWidget>) => {
    const named = restoreNamed ? node.widgets_values_named : undefined
    const held = (name: string, at: number) =>
      named === undefined ? Array.get(valuesOf(node, false), at) : Record.get(named, name)
    const saved = Option.orElse(held("value", 0), () => Option.flatMap(target, (widget) => widget.value))
    const value = Option.getOrUndefined(saved)
    const input = Option.flatMap(target, (widget) => widget.input)
    const kind = Option.match(input, {
      onNone: () => guessedKind("*", value),
      onSome: (slot) =>
        inputKind(slot, {
          value,
          values: {},
          second: false,
          placeholder: placeholderOf(slot, "value"),
          owner: Option.none()
        })
    })
    // What the class of a guess would have is what the file has.
    const mode = Option.filter(held("control_after_generate", 1), (each) => Predicate.isString(each))
    const filter = Option.filter(held("control_filter_list", 2), (each) => Predicate.isString(each))
    const isChoice = WidgetKind.$is("Choice")(kind)
    const [hasMode, hasFilter] = Option.isSome(input)
      ? [isChoice || WidgetKind.$is("Number")(kind), isChoice]
      : [Option.isSome(mode), Option.isSome(filter)]
    const first = Option.flatMap(input, ({ spec }) =>
      NodeSpec.InputSpec.guards.Int(spec) ? Option.fromUndefinedOr(spec.controlMode) : Option.none()
    )
    const control = Option.getOrElse(
      Option.orElse(mode, () => first),
      () => "fixed"
    )
    return [
      plain("value", "value", kind),
      ...(hasMode ? [plain("control_after_generate", controlLabel, WidgetKind.Control({ mode: control }))] : []),
      ...(hasFilter
        ? [plain("control_filter_list", controlLabel, WidgetKind.Text({ text: Option.getOrElse(filter, () => "") }))]
        : [])
    ]
  }

  const noteText = (node: EditorWorkflow.Node): string => asText(valuesOf(node, restoreNamed)[0])

  return (node, spec, shared) => {
    switch (node.type) {
      case "Note":
        return [plain("text", "text", WidgetKind.TextBox({ text: noteText(node), placeholder: "text" }))]
      case "MarkdownNote":
        return [plain("text", "", WidgetKind.Markdown({ text: noteText(node) }))]
      case "PrimitiveNode":
        return Option.match(primitiveTarget(`${node.id}`), {
          onNone: () => [],
          onSome: (target) => controlled(primitiveWidgets(node, target))
        })
      case "Reroute":
        return []
      default:
        return Option.match(Record.get(known, `${node.id}`), {
          onNone: () => controlled(guessWidgets(node)),
          onSome: (widgets) => ownWidgets(node, spec, shared, widgets)
        })
    }
  }
}
