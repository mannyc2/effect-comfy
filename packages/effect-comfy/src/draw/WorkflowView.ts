/**
 * What a workflow shows when it is open in ComfyUI's editor, before anything
 * decides how it looks: its nodes with their sockets and widgets, the links
 * between them, and the groups behind them.
 *
 * `make` reads it from a workflow in the editor's format and the `NodeSpec`s
 * of its classes, by the editor's rules (ComfyUI_frontend 1.61.13). A node
 * whose class is not among the specs, or saved other values than its class has
 * widgets for, is still shown, with the widgets its saved values and names
 * suggest, and its class is listed in `guessed` or `unfit`.
 *
 * `makePart` shows only some of a workflow, and `makeInside` what is in one of
 * its subgraphs. `withPictures`, `withHighlight`, `withFailure` and `withIds`
 * add to a view what the file does not say, and `withoutNotes` leaves some out.
 *
 * @since 0.0.5
 */
import * as Assets from "@effect-diagram/render/Assets"
import { Array, type Data, Effect, Option, Predicate, Record, Result, Schema, String } from "effect"
import { Base64 } from "effect/encoding"
import * as EditorWorkflow from "../workflow/EditorWorkflow.ts"
import type * as NodeSpec from "../workflow/NodeSpec.ts"
import * as Bare from "./internal/bare.ts"
import * as Kinds from "./internal/kinds.ts"
import * as Names from "./internal/names.ts"
import * as NodeWidgets from "./internal/nodeWidgets.ts"
import * as Saved from "./internal/saved.ts"
import * as Secrets from "./internal/secrets.ts"
import * as Slots from "./internal/slots.ts"

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * A place or a size in the editor's canvas units, which are pixels at 100%.
 *
 * @since 0.0.5
 * @category models
 */
export interface Point {
  readonly x: number
  readonly y: number
}

/**
 * A box in the editor's canvas units.
 *
 * @since 0.0.5
 * @category models
 */
export interface Box extends Point {
  readonly width: number
  readonly height: number
}

/**
 * How a socket is drawn: a dot, a ring for an optional input, a grid for an
 * output that gives a list, or the box and arrow that a few custom nodes ask
 * for.
 *
 * @since 0.0.5
 * @category models
 */
export type SlotShape = "Circle" | "Ring" | "Grid" | "Box" | "Arrow"

/**
 * One socket of a node. `widget` is the name of the widget it stands beside,
 * for an input that has one. `list` is its part in a list of inputs that
 * grows: the `Head`, such as the `images` above `image0` and `image1`, or an
 * `Item`. Only an input of a subgraph links to a head, which then has no items.
 * `advanced` when Nodes 2.0 folds it away.
 *
 * @since 0.0.5
 * @category models
 */
export interface Slot {
  readonly name: string
  readonly label: string
  readonly type: string
  readonly shape: SlotShape
  readonly linked: boolean
  readonly widget: Option.Option<string>
  readonly list: Option.Option<"Head" | "Item">
  readonly advanced: boolean
}

/**
 * A picture to show in a node: the `data` of its file, in base64, what kind of
 * file that is, and its size in pixels. `picture` reads one.
 *
 * @since 0.0.5
 * @category models
 */
export interface Picture {
  readonly mime: Assets.Mime
  readonly data: string
  readonly width: number
  readonly height: number
}

/**
 * What a widget is and what it holds.
 *
 * - `Number`: its `value`, or the text that was saved in the place of one, and
 *   how many decimal `places` the editor shows. `lowest` and `highest` say
 *   whether it is at an end of its range, and `share` how far along it is, from 0
 *   to 1, when the range is short enough for Nodes 2.0 to show that.
 * - `Slider`: a number too, and `share` is how full it is. `stops` are the colors
 *   along one that has them, which only Nodes 2.0 draws.
 * - `Choice`: one of a list; `first` and `last` say whether it is at an end,
 *   `file` what kind of file it is when the user can upload one, and `model`
 *   whether it is that of a loader, which Nodes 2.0 calls by the name of the file
 *   alone.
 * - `Control`: the "control after generate" of the widget before it.
 * - `Toggle`: `labels` are what its class calls its two states.
 * - `Text` is one line, `TextBox` several, `Markdown` is shown formatted. An
 *   empty `TextBox` says its `placeholder` in the classic look.
 * - `Picture` is one that the node shows, or a frame of a `video`. A file does not
 *   hold it: `withPictures` puts it there.
 * - `Webcam` is where a node shows what a webcam sees.
 * - `Player` plays a sound: that of a `File`, a `Recording` that is yet to be
 *   made, or `Nothing` until the node has run or has a file.
 * - `Model` is the stage for a 3D model. `frame` is the size in pixels of the
 *   picture that is taken of it, for a node that takes one, `records` says
 *   whether it can take a video too, and `backdrop` whether it can have a picture
 *   behind the model.
 * - `Camera` is what a camera sees.
 * - `Output` is where a node shows some text once it has run.
 * - `Record` is the button that records a sound.
 * - `Resolution` is the size in pixels that the widgets above it come to.
 * - `Color`: `alpha` says whether it can be see-through, which one that is held
 *   as a number cannot.
 * - `Palette` is a list of colors, which only Nodes 2.0 can draw.
 * - `Rows`: rows of the same fields, such as the LoRAs of a stack, which only
 *   Nodes 2.0 can draw. Its `widgets` are, for each row, the `RowTitle`, which is
 *   `removable` when the class can do with fewer rows, and the row's fields; and
 *   last `AddRow`, a button that is `enabled` while it can take more.
 * - `Special`: another that only Nodes 2.0 can draw, such as a curve. `type` is
 *   what ComfyUI calls it (`CURVE`).
 *
 * @since 0.0.5
 * @category models
 */
export type WidgetKind = Data.TaggedEnum<{
  Number: {
    readonly value: number | string
    readonly places: number
    readonly lowest: boolean
    readonly highest: boolean
    readonly share: Option.Option<number>
  }
  Slider: {
    readonly value: number
    readonly places: number
    readonly share: number
    readonly stops: ReadonlyArray<NodeSpec.ColorStop>
  }
  Choice: {
    readonly text: string
    readonly first: boolean
    readonly last: boolean
    readonly file: Option.Option<NodeSpec.UploadKind>
    readonly model: boolean
  }
  Control: { readonly mode: string }
  Toggle: { readonly on: boolean; readonly labels: Option.Option<{ readonly on: string; readonly off: string }> }
  Text: { readonly text: string }
  TextBox: { readonly text: string; readonly placeholder: string }
  Markdown: { readonly text: string }
  Color: { readonly color: string; readonly alpha: boolean }
  Palette: { readonly colors: ReadonlyArray<string> }
  Button: {}
  Picture: { readonly picture: Picture; readonly video: boolean }
  Webcam: {}
  Player: { readonly plays: "File" | "Recording" | "Nothing" }
  Model: { readonly frame: Option.Option<Point>; readonly records: boolean; readonly backdrop: boolean }
  Camera: {}
  Output: {}
  Record: {}
  Resolution: { readonly size: Option.Option<Point> }
  Rows: { readonly widgets: ReadonlyArray<Widget> }
  RowTitle: { readonly removable: boolean }
  AddRow: { readonly enabled: boolean }
  Special: { readonly type: string }
}>

/**
 * @since 0.0.5
 * @category models
 */
export const WidgetKind: Data.TaggedEnum.Constructor<WidgetKind> = Kinds.WidgetKind

/**
 * One widget of a node. `linked` when a link feeds it, so the editor shows its
 * label and not its value. `promoted` when it is that of a node in a subgraph,
 * whose own node shows it. `advanced` when Nodes 2.0 keeps it folded away, which
 * it does with no promoted one. `control` is what the editor does to its value
 * after each run, such as `randomize`, for one with a "control after generate".
 * `height` is what a layout gave it in place of a share of the node's. `secret`
 * when it seems to hold a key or a password (`secrets`).
 *
 * @since 0.0.5
 * @category models
 */
export interface Widget {
  readonly name: string
  readonly label: string
  readonly linked: boolean
  readonly promoted: boolean
  readonly advanced: boolean
  readonly control: Option.Option<string>
  readonly height?: number | undefined
  readonly secret?: boolean | undefined
  readonly kind: WidgetKind
}

/**
 * One node. `position` is the top left of its body, below the title bar, as
 * the editor saves it, and `size` is the body's. `fitted` when the editor makes
 * it no higher than it has to be, whatever its file says. `unfolded` when it
 * shows its advanced inputs in Nodes 2.0, and `pinned` when it was fixed in its
 * place. Its `shape` says which of its corners are round: all of them, none, or,
 * for a `Card`, two.
 *
 * `Inputs` and `Outputs` are the panels at either side of what is in a
 * subgraph, whose `outputs` and `inputs` are the subgraph's own. They have no
 * title bar.
 *
 * `badge` is what a small label above it says. `failed` when ComfyUI stopped at
 * it, and `faded` when something else is to stand out.
 *
 * @since 0.0.5
 * @category models
 */
export interface Node {
  readonly id: string
  readonly classType: string
  readonly title: string
  readonly kind: "Node" | "Subgraph" | "Reroute" | "Inputs" | "Outputs"
  readonly mode: "Active" | "Muted" | "Bypassed"
  readonly collapsed: boolean
  readonly unfolded: boolean
  readonly pinned: boolean
  readonly shape: "Round" | "Box" | "Card"
  readonly position: Point
  readonly size: Option.Option<Point>
  readonly fitted: boolean
  readonly color: Option.Option<string>
  readonly background: Option.Option<string>
  readonly inputs: ReadonlyArray<Slot>
  readonly outputs: ReadonlyArray<Slot>
  readonly widgets: ReadonlyArray<Widget>
  readonly badge: Option.Option<string>
  readonly failed: boolean
  readonly faded: boolean
}

/**
 * One end of a link: a node and the index of its socket.
 *
 * @since 0.0.5
 * @category models
 */
export interface End {
  readonly nodeId: string
  readonly slot: number
}

/**
 * A dot that links are led through. Several from one output can share it.
 *
 * @since 0.0.5
 * @category models
 */
export interface Reroute extends Point {
  readonly id: string
}

/**
 * A place that a layout leads a link through, and the way it runs there: 0 to
 * the right, and a quarter turn, in radians, down.
 *
 * @since 0.0.7
 * @category models
 */
export interface Bend extends Point {
  readonly angle: number
}

/**
 * A link, from an output to an input, by way of the reroute dots in `through`.
 * One that is `hidden` shows as a label at each end, with the name it was given
 * or else its type. `bends` are where a layout leads it around the nodes in its
 * way, after its dots: the picture shows none there.
 *
 * @since 0.0.5
 * @category models
 */
export interface Link {
  readonly id: string
  readonly type: string
  readonly from: End
  readonly to: End
  readonly through: ReadonlyArray<Reroute>
  readonly bends?: ReadonlyArray<Bend> | undefined
  readonly hidden: boolean
  readonly name: Option.Option<string>
  readonly faded: boolean
}

/**
 * A titled box behind the nodes. `index` is its place among the groups of the
 * workflow, which `EditorWorkflow.pick` knows it by.
 *
 * @since 0.0.5
 * @category models
 */
export interface Group {
  readonly index: number
  readonly title: string
  readonly box: Box
  readonly color: Option.Option<string>
  readonly pinned: boolean
  readonly faded: boolean
}

/**
 * The subgraph that a view is the inside of: the title of its node, and the id
 * ComfyUI has for that (`12`, or `12:5` for one in a subgraph itself).
 *
 * @since 0.0.5
 * @category models
 */
export interface Inside {
  readonly id: string
  readonly title: string
}

/**
 * A workflow as the editor shows it. `workflow` is what the view is of, and what
 * goes in the file of a drawing: for a part that part, and for what is `inside` a
 * subgraph the node of that subgraph.
 *
 * The widgets shown for some classes can be a guess: `guessed` holds those that no
 * spec was given for, and `unfit` those that a node saved other values for than
 * the class has widgets, as when the class's own script adds some.
 *
 * @since 0.0.5
 * @category models
 */
export interface WorkflowView {
  readonly workflow: EditorWorkflow.EditorWorkflow
  readonly inside: Option.Option<Inside>
  readonly nodes: ReadonlyArray<Node>
  readonly links: ReadonlyArray<Link>
  readonly groups: ReadonlyArray<Group>
  readonly guessed: ReadonlyArray<string>
  readonly unfit: ReadonlyArray<string>
}

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * Nothing of the workflow goes by this name. `closest` holds the names nearest
 * to it that something of that `sort` does have.
 *
 * @since 0.0.5
 * @category errors
 */
export class UnknownName extends Schema.TaggedError<UnknownName, { readonly brand: unique symbol }>()("UnknownName", {
  given: Schema.String,
  sort: Schema.Literals(["node or group", "subgraph"]),
  closest: Schema.Array(Schema.String)
}) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    const near = Array.map(this.closest, (each) => `"${each}"`)
    const advice = Array.isReadonlyArrayNonEmpty(near)
      ? `Did you mean ${Array.join(near, " or ")}?`
      : "Use the id or the title of one."
    return `"${this.given}" names no ${this.sort} here. ${advice}`
  }
}

/**
 * Several subgraphs have this title: those with the ids in `candidates`.
 *
 * @since 0.0.5
 * @category errors
 */
export class AmbiguousName extends Schema.TaggedError<AmbiguousName, { readonly brand: unique symbol }>()(
  "AmbiguousName",
  { given: Schema.String, candidates: Schema.Array(Schema.String) }
) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    return `"${this.given}" could mean ${Array.join(this.candidates, " or ")}. Use one of those ids instead.`
  }
}

// -----------------------------------------------------------------------------
// Making a view
// -----------------------------------------------------------------------------

/**
 * The view of a workflow, with the `NodeSpec`s of its classes
 * (`EditorWorkflow.classTypes` lists them). Any that are missing leave the
 * widgets of their nodes a guess.
 *
 * **Example** (Reading the widgets of a node)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Schema } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 * const view = Effect.runSync(WorkflowView.make(editor, specs))
 *
 * view.nodes[2].title // => "Empty Latent Image"
 * Array.map(view.nodes[2].widgets, ({ label }) => label) // => ["width", "height", "batch_size"]
 * ```
 *
 * **Example** (Showing a class on its own, with its defaults)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Schema } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * // A few classes have an input that only the editor can fill in, which this drops.
 * const options = { unplaceable: "drop" } as const
 * const alone = EditorWorkflow.fromApi({ "1": { class_type: "KSampler", inputs: {} } }, specs, options)
 * const view = Effect.runSync(Effect.flatMap(alone, (editor) => WorkflowView.make(editor, specs)))
 *
 * view.nodes[0].inputs[0].label // => "model"
 * view.nodes[0].outputs[0].label // => "LATENT"
 * Array.map(view.nodes[0].widgets, ({ label }) => label).includes("sampler_name") // => true
 * ```
 *
 * @since 0.0.5
 * @category constructors
 */
export const make = Effect.fnUntraced(function* (
  editor: EditorWorkflow.EditorWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<WorkflowView> {
  const opened = yield* EditorWorkflow.normalize(editor, specs)
  const known = yield* EditorWorkflow.widgets(opened, specs)
  const virtual = yield* EditorWorkflow.VirtualNodes
  const restoreNamed = yield* EditorWorkflow.NamedValuesRestore
  const subgraphs = Names.subgraphsOf(opened)
  const scale = Saved.scaleOf(opened)
  const linksById = new Map(
    Array.map(opened.links ?? [], (saved) => {
      const link = Saved.linkOf(saved)
      return [link.id, link] as const
    })
  )
  const links = Array.fromIterable(linksById.values())
  const widgetsOf = NodeWidgets.widgetsOf({ nodes: opened.nodes, links }, known, restoreNamed)

  const viewed = Array.map(opened.nodes, (node) => {
    const subgraph = Record.get(subgraphs, node.type)
    const spec =
      Option.isSome(subgraph) || Record.has(virtual, node.type) ? Option.none() : Record.get(specs, node.type)
    // The editor makes a note and a partner's node yellow, until the file says
    // otherwise.
    const isYellow = Names.isNote(node.type) || Option.exists(spec, ({ apiNode }) => apiNode === true)
    const held = Record.get(known, `${node.id}`)
    const shared = Array.map(Option.isSome(subgraph) ? (subgraph.value.inputs ?? []) : [], ({ name }) => name)
    const widgets = widgetsOf(node, spec, shared)
    const inputs = Slots.inputsOf(
      node,
      spec,
      shared,
      Option.map(held, (own) =>
        Record.fromEntries([
          ...Array.map(widgets, ({ name }) => [name, undefined] as const),
          ...Array.map(own, ({ name, value }) => [name, Option.getOrUndefined(value)] as const)
        ])
      )
    )
    const isReroute = node.type === "Reroute"
    const outputs = Slots.outputsOf(node, spec)
    const view: Node = {
      id: `${node.id}`,
      classType: node.type,
      title: Names.titleOf(
        node,
        Option.orElse(
          Option.flatMap(subgraph, ({ name }) => Option.fromUndefinedOr(name)),
          () => Option.map(spec, ({ displayName }) => displayName)
        )
      ),
      kind: Option.isSome(subgraph) ? "Subgraph" : isReroute ? "Reroute" : "Node",
      mode: node.mode === 2 ? "Muted" : node.mode === 4 ? "Bypassed" : "Active",
      collapsed: Saved.hasFlag(node, "collapsed"),
      unfolded: node["showAdvanced"] === true,
      pinned: Saved.hasFlag(node, "pinned"),
      shape: Option.getOrElse(Saved.shapeOf(node["shape"]), () => "Round"),
      position: Option.getOrElse(Saved.pointOf(node["pos"], scale), () => ({ x: 0, y: 0 })),
      size: isReroute ? Option.some(Slots.rerouteSize(outputs)) : Saved.pointOf(node["size"], scale),
      fitted: Option.exists(held, (own) => NodeWidgets.isFitted(node, own, inputs)),
      color: Option.orElse(Saved.colorField(node, "color"), () => (isYellow ? Option.some("#432") : Option.none())),
      background: Option.orElse(Saved.colorField(node, "bgcolor"), () =>
        isYellow ? Option.some("#653") : Option.none()
      ),
      inputs: Array.map(inputs, ({ slot }) => slot),
      outputs,
      widgets,
      badge: Option.none(),
      failed: false,
      faded: false
    }
    return { view, inputs }
  })

  const throughOf = Saved.throughOf(opened, scale)
  const presentationOf = Saved.presentationOf(opened)
  const linkTo = (link: Saved.SavedLink, to: End): Link => ({
    id: `${link.id}`,
    type: link.type,
    from: link.from,
    to,
    through: throughOf(link),
    ...presentationOf(link),
    faded: false
  })

  const [guessed, unfit] = Array.partition(
    Array.filter(
      viewed,
      ({ view: { classType, id, widgets } }) =>
        Array.isReadonlyArrayNonEmpty(widgets) && !Record.has(known, id) && !Record.has(virtual, classType)
    ),
    ({ view: { classType } }) => (Record.has(specs, classType) ? Result.fail(classType) : Result.succeed(classType))
  )

  const allLinks = [
    // A node's input names the link that feeds it.
    ...Array.flatMap(viewed, ({ inputs, view }) =>
      Array.getSomes(
        Array.map(inputs, ({ saved }, slot) =>
          Option.flatMap(saved, ({ link: id }) =>
            Option.map(Predicate.isNotNullish(id) ? Option.fromUndefinedOr(linksById.get(id)) : Option.none(), (link) =>
              linkTo(link, { nodeId: view.id, slot })
            )
          )
        )
      )
    ),
    // What feeds the outputs of a subgraph only the links say.
    ...Array.map(
      Array.filter(links, ({ to }) => to.nodeId === outputsId),
      (link) => linkTo(link, link.to)
    )
  ]

  return {
    workflow: editor,
    inside: Option.none(),
    nodes: Secrets.marked(
      Array.map(viewed, ({ view }) => view),
      allLinks
    ),
    links: allLinks,
    groups: Saved.groupsOf(opened, scale),
    guessed: Array.dedupe(guessed),
    unfit: Array.dedupe(unfit)
  }
})

// The part of a view that goes by any of these names.
const partOf = (view: WorkflowView, names: ReadonlyArray<string>): Effect.Effect<EditorWorkflow.Part, UnknownName> =>
  Effect.map(
    Effect.forEach(names, (name) =>
      Option.match(Names.partNamed(view, name), {
        onNone: () =>
          new UnknownName({ given: name, sort: "node or group", closest: Names.closest(name, Names.partNames(view)) }),
        onSome: (part) => Effect.succeed(part)
      })
    ),
    (parts) => ({
      nodes: Array.dedupe(Array.flatMap(parts, ({ nodes }) => nodes)),
      groups: Array.dedupe(Array.flatMap(parts, ({ groups }) => groups))
    })
  )

/**
 * The view of part of a workflow: the nodes and groups with these names, as if
 * they were all there is (`EditorWorkflow.pick`), so that is also what the
 * `workflow` of the view has. A name is the id of a node, or a title, in
 * capitals or not, of any number of nodes and groups. A group brings what is in
 * it.
 *
 * **Example** (Showing two nodes of a workflow)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 * const view = Effect.runSync(WorkflowView.makePart(editor, {}, ["positive", "3"]))
 *
 * Array.map(view.nodes, ({ title }) => title) // => ["KSampler", "Positive"]
 * view.links.length // => 1
 * ```
 *
 * @since 0.0.5
 * @category constructors
 */
export const makePart = Effect.fnUntraced(function* (
  editor: EditorWorkflow.EditorWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  names: ReadonlyArray<string>
): Effect.fn.Return<WorkflowView, UnknownName> {
  const whole = yield* make(editor, specs)
  const picked = yield* make(EditorWorkflow.pick(editor, yield* partOf(whole, names)), specs)
  return { ...picked, nodes: Secrets.markedAsIn(whole.nodes, picked.nodes) }
})

// The ids LiteGraph gives the two panels beside what is in a subgraph.
const inputsId = "-10"
const outputsId = "-20"

const instanceNamed = (
  opened: EditorWorkflow.EditorWorkflow,
  name: string
): Effect.Effect<Names.Instance, UnknownName | AmbiguousName> =>
  Option.match(Names.instanceAt(opened, name), {
    onSome: (instance) => Effect.succeed(instance),
    onNone: () => {
      const all = Names.instancesOf(opened)
      const [first, ...others] = Names.titled(all, name)
      return first === undefined
        ? new UnknownName({
            given: name,
            sort: "subgraph",
            closest: Names.closest(
              name,
              Array.flatMap(all, ({ id, title }) => [title, id])
            )
          })
        : Array.isReadonlyArrayNonEmpty(others)
          ? new AmbiguousName({ given: name, candidates: Array.map([first, ...others], ({ id }) => id) })
          : Effect.succeed(first)
    }
  })

// The node at the end of this path of ids as a workflow of its own, with the subgraph that it stands for. It is taken
// from the file as its author saved it: a normalized one is not made to be saved.
const aloneAt = (
  editor: EditorWorkflow.EditorWorkflow,
  [first, ...rest]: Array.NonEmptyReadonlyArray<string>
): EditorWorkflow.EditorWorkflow => {
  const alone = EditorWorkflow.pick(editor, { nodes: [first], groups: [] })
  const [holders, subgraphs] = Array.partition(alone.definitions?.subgraphs ?? [], (each) =>
    Array.some(alone.nodes, ({ type }) => type === each.id) ? Result.succeed(each) : Result.fail(each)
  )
  const [holder] = holders
  return holder !== undefined && Array.isReadonlyArrayNonEmpty(rest)
    ? aloneAt({ ...alone, nodes: holder.nodes, definitions: { subgraphs } }, rest)
    : alone
}

/**
 * The view of what is inside one of a workflow's subgraphs, with the two panels
 * that have its inputs and outputs. `name` is the id ComfyUI has for the
 * subgraph's node (`12`, or `12:5` for one that is in a subgraph itself) or its
 * title. The `workflow` of the view has that node and nothing around it.
 *
 * **Example** (Showing what is in a subgraph)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Option } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.subgraphEditor))
 * const view = Effect.runSync(WorkflowView.makeInside(editor, {}, "scale"))
 *
 * view.inside // => Option.some({ id: "2", title: "Scale" })
 * Array.map(view.nodes, ({ classType }) => classType) // => ["ImageScaleBy"]
 * ```
 *
 * @since 0.0.5
 * @category constructors
 */
export const makeInside = Effect.fnUntraced(function* (
  editor: EditorWorkflow.EditorWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  name: string
): Effect.fn.Return<WorkflowView, UnknownName | AmbiguousName> {
  const opened = yield* EditorWorkflow.normalize(editor, specs)
  const { id, node, subgraph, title } = yield* instanceNamed(opened, name)
  // One that does not say in which look it was saved was in that of the workflow.
  const extra = {
    ...Record.getSomes({ workflowRendererVersion: Record.get(editor.extra ?? {}, "workflowRendererVersion") }),
    ...Option.getOrUndefined(Saved.decodeRecord(subgraph["extra"]))
  }
  const definitions = opened.definitions ?? {}
  const { nodes, links, ...view } = yield* make({ ...subgraph, version: 1, extra, definitions }, specs)
  // The panel shows the widgets of these nodes that the one outside does.
  const { nodes: outside } = yield* make({ nodes: [node], definitions }, specs)
  const widgets = Array.map(
    Array.filter(
      Array.flatMap(outside, (each) => each.widgets),
      ({ promoted }) => promoted
    ),
    (widget) => ({ ...widget, linked: false })
  )
  const scale = Saved.scaleOf({ extra })
  const panel = (kind: "Inputs" | "Outputs", saved: unknown, slots: ReadonlyArray<Slot>): Option.Option<Node> =>
    Option.map(
      Option.flatMap(Saved.decodeRecord(saved), ({ bounding }) => Saved.boxOf(bounding, scale)),
      (box) => ({
        id: kind === "Inputs" ? inputsId : outputsId,
        classType: "",
        title: kind,
        kind,
        mode: "Active",
        collapsed: false,
        unfolded: false,
        pinned: false,
        shape: "Round",
        position: { x: box.x, y: box.y },
        size: Option.some({ x: box.width, y: box.height }),
        fitted: false,
        color: Option.none(),
        background: Option.none(),
        inputs: kind === "Inputs" ? [] : slots,
        outputs: kind === "Inputs" ? slots : [],
        widgets: kind === "Inputs" ? widgets : [],
        badge: Option.none(),
        failed: false,
        faded: false
      })
    )
  return {
    ...view,
    workflow: aloneAt(editor, String.split(id, ":")),
    inside: Option.some({ id, title }),
    nodes: Secrets.marked(
      [
        ...nodes,
        ...Array.getSomes([
          panel(
            "Inputs",
            subgraph["inputNode"],
            Slots.panelSlots(
              subgraph.inputs ?? [],
              Slots.slotsAt(
                inputsId,
                Array.map(links, ({ from }) => from)
              ),
              widgets
            )
          ),
          panel(
            "Outputs",
            subgraph["outputNode"],
            Slots.panelSlots(
              subgraph.outputs ?? [],
              Slots.slotsAt(
                outputsId,
                Array.map(links, ({ to }) => to)
              ),
              []
            )
          )
        ])
      ],
      links
    ),
    links
  }
})

// The id a node has in the view, of the one ComfyUI has for it. ComfyUI writes
// where a node is in full, so one with a `:` that starts otherwise is elsewhere.
const ownId = (inside: WorkflowView["inside"], id: string): Option.Option<string> =>
  Option.match(inside, {
    onNone: () => Option.some(id),
    onSome: (subgraph) =>
      String.startsWith(id, `${subgraph.id}:`)
        ? Option.some(String.slice(id, subgraph.id.length + 1))
        : Option.liftPredicate(id, (plain) => !String.includes(plain, ":"))
  })

const hasNode = (nodes: ReadonlyArray<Node>, id: string): boolean =>
  Array.some(nodes, (node) => !Names.isPanel(node) && node.id === id)

const exactNode = ({ inside, nodes }: WorkflowView, id: string): Option.Option<string> =>
  Option.flatMap(ownId(inside, id), (own) => Array.findFirst(Names.spellings(own), (each) => hasNode(nodes, each)))

/**
 * The node of a view that shows what ComfyUI says of the node with this id:
 * that node or, for one that is in a subgraph (`12:5`), the outermost node of
 * the view that it is in. None when the view shows neither.
 *
 * **Example** (Finding the node for one that ran in a subgraph)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.subgraphEditor))
 * const view = Effect.runSync(WorkflowView.make(editor, {}))
 *
 * WorkflowView.nodeFor(view, "2:4") // => Option.some("2")
 * WorkflowView.nodeFor(view, "5") // => Option.none()
 * ```
 *
 * @since 0.0.5
 * @category getters
 */
export const nodeFor = (view: WorkflowView, id: string): Option.Option<string> =>
  Option.orElse(exactNode(view, id), () =>
    Option.filter(
      Option.map(ownId(view.inside, id), (own) => Array.headNonEmpty(String.split(own, ":"))),
      (outer) => hasNode(view.nodes, outer)
    )
  )

/**
 * One group of a workflow with all that is in it, as the editor counts it, for
 * `EditorWorkflow.pick`. A title can be that of several groups and nodes, all
 * of which `makePart` takes: this is of the one group.
 *
 * **Example** (Taking one group out of a workflow)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(
 *   EditorWorkflow.decode({
 *     nodes: [
 *       { id: 1, type: "Note", title: "Prompts", pos: [500, 40], size: [100, 40] },
 *       { id: 2, type: "Note", pos: [20, 40], size: [100, 40] }
 *     ],
 *     groups: [{ title: "Prompts", bounding: [0, 0, 200, 200] }]
 *   })
 * )
 * const view = Effect.runSync(WorkflowView.make(editor, {}))
 *
 * Array.map(view.groups, (group) => WorkflowView.partInGroup(view, group)) // => [{ nodes: ["2"], groups: [0] }]
 * ```
 *
 * @since 0.0.10
 * @category getters
 */
export const partInGroup = (view: WorkflowView, group: Group): EditorWorkflow.Part => Names.partIn(view, [group.box])

/**
 * The view with the nodes and groups of these names as they are and all else
 * faded, the links to other nodes too. Names are as for `makePart`.
 *
 * **Example** (Pointing at the sampler)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 * const view = Effect.runSync(WorkflowView.make(editor, {}))
 * const lit = Effect.runSync(WorkflowView.withHighlight(view, ["KSampler"]))
 *
 * Array.filter(lit.nodes, ({ faded }) => !faded).length // => 1
 * Effect.runSync(Effect.flip(WorkflowView.withHighlight(view, ["Sampler"]))).message // => '"Sampler" names no node or group here. Did you mean "KSampler"?'
 * ```
 *
 * @since 0.0.5
 * @category combinators
 */
export const withHighlight = (
  view: WorkflowView,
  names: ReadonlyArray<string>
): Effect.Effect<WorkflowView, UnknownName> =>
  Effect.map(partOf(view, names), (part) => {
    const [nodes, groups] = [new Set(part.nodes), new Set(part.groups)]
    return {
      ...view,
      nodes: Array.map(view.nodes, (node) => ({ ...node, faded: !nodes.has(node.id) })),
      links: Array.map(view.links, (link) => ({
        ...link,
        faded: !nodes.has(link.from.nodeId) || !nodes.has(link.to.nodeId)
      })),
      groups: Array.map(view.groups, (group) => ({ ...group, faded: !groups.has(group.index) }))
    }
  })

/**
 * The view with the node that ComfyUI stopped at marked as the editor marks it,
 * by the id ComfyUI has for it (`nodeFor`).
 *
 * **Example** (Marking a node that failed in a subgraph)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.subgraphEditor))
 * const view = WorkflowView.withFailure(Effect.runSync(WorkflowView.make(editor, {})), "2:4")
 *
 * Array.map(view.nodes, ({ failed, title }) => [title, failed]) // => [["Photo", false], ["Scale", true], ["SaveImage", false]]
 * ```
 *
 * @since 0.0.5
 * @category combinators
 */
export const withFailure = (view: WorkflowView, id: string): WorkflowView => {
  const failed = nodeFor(view, id)
  return {
    ...view,
    nodes: Array.map(view.nodes, (node) => (Option.contains(failed, node.id) ? { ...node, failed: true } : node))
  }
}

/**
 * Whether a node is a note of the workflow's author, which runs nothing.
 *
 * @since 0.0.7
 * @category guards
 */
export const isNote = ({ classType }: Node): boolean => Names.isNote(classType)

/**
 * The view without the notes of its author, for a picture of what runs. The
 * `workflow` of the view keeps them.
 *
 * **Example** (Leaving out a note)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const file = { nodes: [{ id: 1, type: "Note", widgets_values: ["Try 30 steps"] }, { id: 2, type: "KSampler" }], links: [] }
 * const view = Effect.runSync(WorkflowView.make(Effect.runSync(EditorWorkflow.decode(file)), {}))
 *
 * Array.map(WorkflowView.withoutNotes(view).nodes, ({ classType }) => classType) // => ["KSampler"]
 * ```
 *
 * @since 0.0.7
 * @category combinators
 */
export const withoutNotes = (view: WorkflowView): WorkflowView => ({
  ...view,
  nodes: Array.filter(view.nodes, (node) => !isNote(node))
})

/**
 * A widget that seems to hold a key or a password, by its name and the id that
 * ComfyUI has for its node (`12:5` for one in a subgraph).
 *
 * @since 0.0.8
 * @category models
 */
export interface Secret {
  readonly nodeId: string
  readonly name: string
}

const secretsShown = ({ inside, nodes }: WorkflowView): ReadonlyArray<Secret> =>
  Array.flatMap(nodes, (node) =>
    Array.map(Secrets.secretsOf(node.widgets), ({ name }) => ({
      nodeId: Option.match(inside, {
        onNone: () => node.id,
        // A panel shows the widgets of the subgraph's own node.
        onSome: ({ id }) => (node.kind === "Inputs" ? id : `${id}:${node.id}`)
      }),
      name
    }))
  )

/**
 * The widgets of a workflow that seem to hold a key or a password, in its
 * subgraphs too. ComfyUI saves these as any other value and shows them, so they
 * are in the file of the workflow, in that of a drawing with it, and often to be
 * seen in the picture. It goes by what a widget is called, or the input that a node
 * gives its only text to, so it can miss one. Give it the whole workflow, also for a
 * drawing of a part: that has no link to an input outside it.
 *
 * **Example** (Finding a key before sharing a picture)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(
 *   EditorWorkflow.decode({
 *     nodes: [{ id: 7, type: "AskModel", inputs: [{ name: "api_key", widget: { name: "api_key" } }], widgets_values: ["sk-1"] }]
 *   })
 * )
 *
 * Effect.runSync(WorkflowView.secrets(editor, {})) // => [{ nodeId: "7", name: "api_key" }]
 * ```
 *
 * @since 0.0.8
 * @category getters
 */
export const secrets = Effect.fnUntraced(function* (
  editor: EditorWorkflow.EditorWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<ReadonlyArray<Secret>> {
  // What is in a subgraph is the same in each place that has it.
  const subgraphs = Array.dedupeWith(
    Names.instancesOf(yield* EditorWorkflow.normalize(editor, specs)),
    (one, other) => one.subgraph.id === other.subgraph.id
  )
  const insides = yield* Effect.forEach(subgraphs, ({ id }) => Effect.option(makeInside(editor, specs, id)))
  return Array.dedupe(
    Array.flatMap([yield* make(editor, specs), ...Array.getSomes(insides)], (view) => secretsShown(view))
  )
})

/**
 * The view with each node's id on a badge above it, as the editor shows it when
 * its settings ask for that.
 *
 * **Example** (Showing the ids)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Option } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.subgraphEditor))
 * const view = WorkflowView.withIds(Effect.runSync(WorkflowView.make(editor, {})))
 *
 * Array.getSomes(Array.map(view.nodes, ({ badge }) => badge)) // => ["#1", "#2", "#3"]
 * ```
 *
 * @since 0.0.5
 * @category combinators
 */
export const withIds = (view: WorkflowView): WorkflowView => ({
  ...view,
  nodes: Array.map(view.nodes, (node) => (Names.isPanel(node) ? node : { ...node, badge: Option.some(`#${node.id}`) }))
})

/**
 * A picture from the bytes of its file: a PNG, JPEG or GIF, or a WebP or AVIF,
 * which only an SVG can show (`WorkflowImage.fitsPng`). None for any other file.
 *
 * It leaves out what the file says beside the picture. A PNG that ComfyUI saved
 * has its prompt and its workflow in it, and a photo can have the place it was
 * taken at, all of which would otherwise be in the SVG.
 *
 * **Example** (Reading a picture, and a file that is none)
 *
 * ```ts import.meta.vitest
 * import { Option } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 *
 * const header = Samples.pngChunk("IHDR", Uint8Array.of(0, 0, 0, 64, 0, 0, 0, 48, 8, 2, 0, 0, 0))
 *
 * Option.map(WorkflowView.picture(Samples.png(header)), ({ height, mime, width }) => [mime, width, height]) // => Option.some(["image/png", 64, 48])
 * WorkflowView.picture(new TextEncoder().encode("a fox")) // => Option.none()
 * ```
 *
 * @since 0.0.5
 * @category constructors
 */
export const picture = (bytes: Uint8Array): Option.Option<Picture> =>
  Option.flatMap(
    Option.all([Assets.mimeOf(bytes), Option.filter(Assets.sizeOf(bytes), ({ height, width }) => width * height > 0)]),
    ([mime, { height, width }]) =>
      Option.map(Bare.bare(mime, bytes), (file) => ({ mime, data: Base64.encode(file), width, height }))
  )

/**
 * The view with pictures in some of its nodes, by the id ComfyUI has for the
 * node that made each (`nodeFor`): below its widgets, which is where the editor
 * shows what a `LoadImage` holds and a `SaveImage` made. One in place of another
 * on a view from `WorkflowImage.place` has the room of the one before.
 *
 * **Example** (Showing the image a run made)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Option } from "effect"
 * import { WorkflowView } from "effect-comfy/draw"
 * import { Samples } from "effect-comfy/testing"
 * import { EditorWorkflow } from "effect-comfy/workflow"
 *
 * const header = Samples.pngChunk("IHDR", Uint8Array.of(0, 0, 0, 64, 0, 0, 0, 48, 8, 2, 0, 0, 0))
 * const image = Option.getOrThrow(WorkflowView.picture(Samples.png(header)))
 * const editor = Effect.runSync(EditorWorkflow.decode(Samples.txt2imgEditor))
 * const view = WorkflowView.withPictures(Effect.runSync(WorkflowView.make(editor, {})), { "9": image })
 *
 * Array.last(view.nodes[6].widgets).pipe(Option.map(({ kind }) => WorkflowView.WidgetKind.$is("Picture")(kind))) // => Option.some(true)
 * ```
 *
 * @since 0.0.5
 * @category combinators
 */
export const withPictures = (view: WorkflowView, pictures: Readonly<Record<string, Picture>>): WorkflowView => {
  const given = Record.toEntries(pictures)
  const mapped = (find: (id: string) => Option.Option<string>) =>
    Array.getSomes(
      Array.map(given, ([id, own]) => Option.map(find(id), (node): readonly [string, Picture] => [node, own]))
    )
  const shown = Record.fromEntries([
    ...mapped((id) => nodeFor(view, id)),
    // One for the node itself goes before those of the nodes in it.
    ...mapped((id) => exactNode(view, id))
  ])
  return {
    ...view,
    nodes: Array.map(view.nodes, (node) =>
      Option.match(Record.get(shown, node.id), { onNone: () => node, onSome: (own) => showing(node, own) })
    )
  }
}

// The classes that have a video, so that a picture on one is a frame of it.
const films: ReadonlyArray<string> = ["LoadVideo", "SaveVideo", "SaveWEBM"]

// A node with this picture at its end, in place of any it shows. On a node that
// has its place already, that is in the room of the one before.
const showing = (node: Node, shown: Picture): Node => {
  const isPicture = ({ kind }: Widget) => WidgetKind.$is("Picture")(kind)
  const widget = NodeWidgets.plain(
    "picture",
    "",
    WidgetKind.Picture({ picture: shown, video: Array.contains(films, node.classType) })
  )
  const placed = Option.match(
    Array.findFirst(node.widgets, (each) => isPicture(each)),
    {
      onNone: () => widget,
      onSome: ({ height }) => ({ ...widget, height })
    }
  )
  return { ...node, widgets: [...Array.filter(node.widgets, (each) => !isPicture(each)), placed] }
}
