/**
 * Templates: a workflow in ComfyUI's API format whose inputs can be named and
 * set, checked against the server's node definitions.
 *
 * `make` reads a workflow with the `NodeSpec`s of the classes it uses and
 * lists its parameters: every input that takes a value, whether or not it is
 * declared. Optional `Settings` add names, descriptions and defaults on top.
 * `apply` sets values and returns a workflow ready to queue. Both report
 * every problem at once in one `TemplateInvalid`, before anything reaches
 * ComfyUI, which would silently ignore a misspelled input.
 *
 * A parameter answers to its address, `<nodeId>.<input>` (`"6.text"`), to
 * `<title>.<input>` (`"Positive.text"`) when one node with that title has that
 * input, and to the names its settings give it. Names are matched whole, so
 * titles and inputs may contain dots. An address always means its own input: a
 * node titled `2` gives no `2.text` while node 2 has a `text`.
 *
 * Everything here is pure, except that `apply` draws seeds from `Random` when
 * asked to.
 *
 * @since 0.0.0
 */
import { Array, Effect, HashSet, Option, Order, Predicate, Random, Record, Result, Schema, String } from "effect"
import { ApiNode, type ApiWorkflow } from "./ApiWorkflow.ts"
import * as ApiGraph from "../internal/apiGraph.ts"
import * as Offered from "../internal/choices.ts"
import * as Closest from "../internal/closest.ts"
import * as FileList from "../internal/fileList.ts"
import * as JsonValue from "../internal/jsonValue.ts"
import * as DecimalText from "./internal/decimalText.ts"
import * as EditorInputs from "../internal/editorInputs.ts"
import * as Format from "./internal/format.ts"
import * as InputNames from "./internal/inputNames.ts"
import * as InputSlots from "./internal/inputSlots.ts"
import * as NodeSpec from "./NodeSpec.ts"

// -----------------------------------------------------------------------------
// Settings
// -----------------------------------------------------------------------------

/**
 * The key under a saved workflow's `extra` that holds its `Settings`.
 * ComfyUI's editor keeps it and ignores it.
 *
 * @since 0.0.0
 * @category settings
 */
export const settingsKey = "effect-comfy"

/**
 * One declared parameter: the input it sets (an address or `title.input`),
 * and optionally a description and a default that replaces the workflow's
 * value.
 *
 * @since 0.0.0
 * @category settings
 */
export const ParameterSettings = Schema.Struct({
  input: Schema.String,
  description: Schema.optional(Schema.String),
  default: Schema.optional(JsonValue.JsonValue)
})

/**
 * Names, descriptions and defaults for a template's inputs. They never limit
 * what can be set: every input that takes a value stays settable by its
 * address.
 *
 * @since 0.0.0
 * @category settings
 */
export const Settings = Schema.Struct({
  description: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Record(Schema.String, ParameterSettings))
})

/**
 * @since 0.0.0
 * @category settings
 */
export type Settings = typeof Settings.Type

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * An input a template can set. The inputs a DynamicCombo's option adds are
 * parameters too, named under it (`resize_type.width` when `resize_type`
 * holds an option with a `width`), as are the fields of a DynamicGroup's rows
 * (`loras.0.lora_name`, `loras.1.lora_name`); the DynamicCombo or
 * DynamicGroup itself is not, since it decides which inputs the node has. An
 * input that is otherwise linked is one where ComfyUI takes a list as well, such
 * as the boxes of Create Bounding Boxes.
 *
 * - `address`: `<nodeId>.<input>`, always unique.
 * - `names`: the other names it answers to: `<title>.<input>` when that means
 *   no other input (of a node with the same title, say, or at that address),
 *   and the names its settings give it.
 * - `required`: whether its node needs it. A list in a link's place is required
 *   only when no output node can run without it, of those `make` was asked for or
 *   else of all: ComfyUI runs the ones that have what they need. When any of
 *   several such lists is enough, none is required, and `apply` asks for them
 *   when it is given none.
 * - `value`: its value in the workflow (or its settings default), absent when
 *   the workflow leaves an optional input out.
 *
 * @since 0.0.0
 * @category models
 */
export const Parameter = Schema.Struct({
  address: Schema.String,
  nodeId: Schema.String,
  input: Schema.String,
  classType: Schema.String,
  title: Schema.optional(Schema.String),
  names: Schema.Array(Schema.String),
  description: Schema.optional(Schema.String),
  required: Schema.Boolean,
  value: Schema.optional(Schema.Unknown),
  spec: NodeSpec.InputSpec
})

/**
 * @since 0.0.0
 * @category models
 */
export type Parameter = typeof Parameter.Type

/**
 * A node whose class is an output node (it saves or shows a result).
 *
 * @since 0.0.0
 * @category models
 */
export const OutputNode = Schema.Struct({
  nodeId: Schema.String,
  classType: Schema.String,
  title: Schema.optional(Schema.String)
})

/**
 * @since 0.0.0
 * @category models
 */
export type OutputNode = typeof OutputNode.Type

/**
 * A checked workflow with its parameters and output nodes. `workflow`
 * already holds the settings' defaults, and `settings` are the settings it
 * was made with.
 *
 * `missing` lists the required links, lists in a link's place and DynamicCombos
 * that the workflow leaves out. ComfyUI runs the output nodes it can, so `apply`
 * reports them only when each of the output nodes it is asked for needs one.
 *
 * @since 0.0.0
 * @category models
 */
export const Template = Schema.Struct({
  workflow: Schema.Record(Schema.String, ApiNode),
  settings: Schema.optional(Settings),
  description: Schema.optional(Schema.String),
  parameters: Schema.Array(Parameter),
  outputs: Schema.Array(OutputNode),
  missing: Schema.Array(Schema.Struct({ nodeId: Schema.String, classType: Schema.String, input: Schema.String }))
})

/**
 * @since 0.0.0
 * @category models
 */
export type Template = typeof Template.Type

/**
 * What a caller needs to set a template's values and read its results: the
 * template without its workflow. `settings` are the ones the template was
 * made with, given or read from a saved workflow.
 *
 * @since 0.0.0
 * @category models
 */
export const Description = Schema.Struct({
  settings: Schema.optional(Settings),
  description: Schema.optional(Schema.String),
  parameters: Schema.Array(Parameter),
  outputs: Schema.Array(OutputNode)
})

/**
 * @since 0.0.0
 * @category models
 */
export type Description = typeof Description.Type

/**
 * What `DescribeTemplate` answers with, and what `TemplateTools.fields` turns
 * into a tool's input. A description cannot be applied, since `apply` needs
 * the workflow, so keep the `Template` to run it.
 *
 * **Example** (Describing a template without its workflow)
 *
 * ```ts import.meta.vitest
 * import { Effect, Predicate, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const template = Effect.runSync(Template.make(Samples.txt2img, specs, { description: "A cat in a hat" }))
 * const description = Template.describe(template)
 *
 * description.description // => "A cat in a hat"
 * description.outputs // => [{ nodeId: "9", classType: "SaveImage", title: "Save Image" }]
 * Predicate.hasProperty(description, "workflow") // => false
 * ```
 *
 * @since 0.0.0
 * @category models
 */
export const describe = (template: Template): Description => ({
  settings: template.settings,
  description: template.description,
  parameters: template.parameters,
  outputs: template.outputs
})

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * The choices an `UnknownChoice` offers in place of the value it was given:
 *
 * - `Closest`: the choices nearest to the value.
 * - `All`: none is near, so every one of the input's choices, when there are
 *   ten or fewer. It is empty when the server lists none (a model folder with
 *   no file in it, say).
 * - `Many`: none is near and there are more than ten; `count` says how many.
 *
 * @since 0.0.0
 * @category errors
 */
export const Choices = Offered.Choices

/**
 * @since 0.0.0
 * @category errors
 */
export type Choices = typeof Choices.Type

// The names nearest to one that matches nothing. A problem from a server
// older than this field decodes with none, and code written before it can
// still make one without it.
const NearestNames = Schema.Array(Schema.String).pipe(
  Schema.withDecodingDefault(Effect.succeed([])),
  Schema.withConstructorDefault(Effect.succeed([]))
)

/**
 * One thing wrong with a template or with the values given to it.
 *
 * - `EditorFormat`: the file is the editor's format (File → Save), not the API
 *   format (Export (API)). `EditorWorkflow.toApi` converts it.
 * - `BadSettings`: the settings a saved workflow carries are not readable.
 * - `MalformedNode`: a top-level entry is not a node.
 * - `UnknownNodeClass`: the server has no such class (a missing custom node),
 *   or its definition fails there.
 * - `UnknownInput`: the node sets an input its class does not declare, whose
 *   name is close to one that the node leaves out (`closest`), or which one of
 *   the class's dynamic inputs does not expand into. A template carries any
 *   other as it is: a custom node can add widgets in the editor that its class
 *   does not declare, and a class can take inputs of any name, as one that
 *   loads a list of LoRAs does (`lora_1`, `lora_2`). ComfyUI ignores those that
 *   a class does not take.
 * - `NoOutputNode`: no node saves or shows a result, so ComfyUI would run
 *   nothing and refuses the workflow. It is not reported while an entry is
 *   not a node or a node's class is unknown, since that one may be an
 *   output node.
 * - `MalformedLink`: an input holds a list that is not a link, the id of a
 *   node and the number of one of its outputs, and ComfyUI reads it as one: any
 *   list, or a list value (`{ "__value__": [...] }`) of one text and one number.
 * - `MissingSource`: an input is linked to a node the workflow does not have.
 * - `MissingOutput`: an input is linked to an output that its source node's
 *   class (`sourceClass`) does not have; `outputs` is how many it has.
 * - `MissingInput`: a required input that takes no value a template can set
 *   is missing: a link, a DynamicCombo, or a widget only the editor fills,
 *   such as a 3D viewer's state (`NodeSpec` reads both links and those
 *   widgets as links). ComfyUI runs each output node that is complete,
 *   missing none of these on itself or on a node it reads from, and reports
 *   the rest when the workflow is queued. So these are reported only when no
 *   checked output node (all of them, or those named in `MakeOptions.outputs`
 *   and `ApplyOptions.outputs`) is complete, on every checked output node and
 *   every node one reads from; ComfyUI never runs another node. A
 *   DynamicCombo is the one it does not report: it runs the node without,
 *   which then fails and ends the run of the others too, unless the node has
 *   a default of its own, as `SaveVideo` has for `format.codec`. Nothing it
 *   tells of a class says which.
 * - `Loop`: `nodes` feed each other in a loop, which ComfyUI cannot run.
 * - `UnknownName`: a name matches no input; `closest` holds the names nearest
 *   to it.
 * - `AmbiguousName`: a name matches several inputs, listed in `candidates`.
 * - `NotSettable`: the input is connected to another node, takes a
 *   connection rather than a value, is a DynamicCombo, whose option a
 *   template cannot switch yet, or is one the editor fills itself, or works
 *   another out from (CustomCombo's choice, which its index follows).
 * - `BadValue`: the value fails the input's checks. For text given to an `Int`
 *   or `Float`, the message says why it reads as no number: `Expected a
 *   decimal number, got "0x10"`.
 * - `UnknownChoice`: the value is not in the input's choice list (such as a
 *   model file the server does not have), or a DynamicCombo holds a key none
 *   of its options has; `choices` holds the choices nearest to it, all of
 *   them when none is near and there are few, or how many there are (see
 *   `Choices`).
 * - `Conflict`: several names set the same input.
 * - `MissingValue`: a required input has no value, or none of the output nodes
 *   can run without this list in a link's place, or another one that is reported.
 * - `NotUploadable`: a file was given for an input that does not take uploads.
 * - `UnknownOutput`: a name matches no output node; `closest` holds the ids
 *   and titles nearest to it.
 *
 * `name` is the name as the caller or the settings wrote it.
 *
 * @since 0.0.0
 * @category errors
 */
export const Problem = Schema.TaggedUnion({
  EditorFormat: {},
  BadSettings: { message: Schema.String },
  MalformedNode: { nodeId: Schema.String, message: Schema.String },
  UnknownNodeClass: { nodeId: Schema.String, classType: Schema.String },
  UnknownInput: {
    nodeId: Schema.String,
    classType: Schema.String,
    input: Schema.String,
    closest: Schema.optional(Schema.Array(Schema.String))
  },
  NoOutputNode: {},
  MalformedLink: { nodeId: Schema.String, input: Schema.String },
  MissingSource: { nodeId: Schema.String, input: Schema.String, source: Schema.String },
  MissingOutput: {
    nodeId: Schema.String,
    input: Schema.String,
    source: Schema.String,
    sourceClass: Schema.String,
    slot: Schema.Int,
    outputs: Schema.Int
  },
  MissingInput: { nodeId: Schema.String, classType: Schema.String, input: Schema.String },
  Loop: { nodes: Schema.NonEmptyArray(Schema.String) },
  UnknownName: { name: Schema.String, closest: NearestNames },
  AmbiguousName: { name: Schema.String, candidates: Schema.Array(Schema.String) },
  NotSettable: { name: Schema.String, address: Schema.String, reason: Schema.String },
  BadValue: { name: Schema.String, address: Schema.String, message: Schema.String },
  UnknownChoice: {
    name: Schema.String,
    address: Schema.String,
    value: NodeSpec.Choice,
    choices: Choices
  },
  Conflict: { address: Schema.String, names: Schema.Array(Schema.String) },
  MissingValue: { address: Schema.String },
  NotUploadable: { name: Schema.String, address: Schema.String },
  UnknownOutput: { name: Schema.String, closest: NearestNames }
})

/**
 * @since 0.0.0
 * @category errors
 */
export type Problem = typeof Problem.Type

// What to do instead of a value that is not one of an input's choices.
const offer: (choices: Choices) => string = Choices.match({
  Closest: ({ choices }) => Format.suggest(choices, ""),
  All: ({ choices }) =>
    choices.length === 0
      ? "The server has no choices for it. Add one to the server (such as a model file), then try again."
      : choices.length === 1
        ? `Its only choice is ${Format.eitherOf(choices)}.`
        : `Use one of its choices: ${Format.eitherOf(choices)}.`,
  Many: ({ count }) => `The server has ${count} choices for it. List the parameters to see them.`
})

/**
 * What is wrong, and what to do about it.
 *
 * **Example** (Explaining a name that matches no input)
 *
 * ```ts import.meta.vitest
 * import { Template } from "effect-comfy/workflow"
 *
 * const problem = Template.Problem.cases.UnknownName.make({ name: "positive.text", closest: ["Positive.text"] })
 *
 * Template.describeProblem(problem) // => '"positive.text" names no input of this workflow. Did you mean "Positive.text"?'
 * ```
 *
 * @since 0.0.0
 * @category errors
 */
export const describeProblem: (problem: Problem) => string = Problem.match({
  EditorFormat: () =>
    "This workflow is in the editor's format (File > Save). Export it in the API format (File > Export (API)), or convert it with EditorWorkflow.toApi.",
  BadSettings: ({ message }) =>
    `The workflow's ${settingsKey} settings cannot be read: ${message}. Fix them, or remove them to use the defaults.`,
  MalformedNode: ({ message, nodeId }) =>
    `Node ${nodeId} is not a ComfyUI node: ${message}. Export the workflow from ComfyUI again.`,
  UnknownNodeClass: ({ classType, nodeId }) => Format.unknownNodeClass(nodeId, classType),
  UnknownInput: ({ classType, closest, input, nodeId }) =>
    `Node ${nodeId} sets "${input}", which ${classType} does not have. ${Format.suggest(closest ?? [], "Remove it, or update the node to the version that has it.")}`,
  NoOutputNode: () =>
    "The workflow has no output node, one that saves or shows a result (such as SaveImage or PreviewImage), so ComfyUI would run nothing and refuses it. Add one, linked to the result to keep.",
  MalformedLink: ({ input, nodeId }) => Format.malformedLink(nodeId, input),
  MissingSource: ({ input, nodeId, source }) => Format.missingSource(nodeId, input, source),
  MissingOutput: (link) => Format.missingOutput(link),
  MissingInput: ({ classType, input, nodeId }) =>
    `Node ${nodeId} (${classType}) requires ${input}, which the workflow neither links nor gives a value. Link it to another node's output, or, when it has options, give it the key of one. When the editor fills it (a 3D viewer's state, say), export the workflow from the editor with File > Export (API).`,
  Loop: ({ nodes }) => Format.loop(nodes),
  UnknownName: ({ closest, name }) =>
    `"${name}" names no input of this workflow. ${Format.suggest(closest, "List the parameters to see the names it takes.")}`,
  AmbiguousName: ({ candidates, name }) =>
    `"${name}" could mean ${Array.join(candidates, " or ")}. Use one of those addresses instead.`,
  NotSettable: ({ address, name, reason }) =>
    `"${name}" (${address}) cannot be set: ${reason}. Set an input that takes a value instead.`,
  BadValue: ({ address, message, name }) => `"${name}" (${address}): ${message}. Give it a value the input takes.`,
  UnknownChoice: ({ address, choices, name, value }) =>
    `"${name}" (${address}) is ${Format.quote(value)}, which is not one of the server's choices for it. ${offer(choices)}`,
  Conflict: ({ address, names }) =>
    `${address} is set more than once, by ${Array.join(names, " and ")}. Keep one of them.`,
  MissingValue: ({ address }) => `${address} is required and has no value. Give it one by its address or a name.`,
  NotUploadable: ({ address, name }) =>
    `"${name}" (${address}) does not take an uploaded file. Upload to an image input, or give this one a value.`,
  UnknownOutput: ({ closest, name }) =>
    `"${name}" names no output node of this workflow. ${Format.suggest(closest, "Use the title or id of one of its output nodes.")}`
})

/**
 * A template, or the values given to it, cannot be used. `problems` lists
 * every problem found, so they can all be fixed in one pass.
 *
 * @since 0.0.0
 * @category errors
 */
export class TemplateInvalid extends Schema.TaggedError<TemplateInvalid, { readonly brand: unique symbol }>()(
  "TemplateInvalid",
  { problems: Schema.NonEmptyArray(Problem) }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return Array.join(
      Array.map(this.problems, (problem) => describeProblem(problem)),
      "\n"
    )
  }
}

const failIfAny = (problems: ReadonlyArray<Problem>): Effect.Effect<void, TemplateInvalid> =>
  Array.isReadonlyArrayNonEmpty(problems) ? Effect.fail(new TemplateInvalid({ problems })) : Effect.void

// -----------------------------------------------------------------------------
// Checking a value
// -----------------------------------------------------------------------------

const isChoice = Schema.is(NodeSpec.Choice)

const isNumberInput = NodeSpec.InputSpec.isAnyOf(["Int", "Float"])

// An input a value is checked against: a parameter, or a DynamicCombo, whose
// value `make` checks although a template cannot set it.
type Checked = Pick<Parameter, "address" | "spec">

// The message for a value that fails its input. Text given for a number, as
// `valuesFromText` leaves text that reads as no number, says why it does not
// read as one (`0x10` is not decimal) rather than only that it is no number.
const messageFor = (input: Checked, value: unknown, message: string): string =>
  isNumberInput(input.spec) && Predicate.isString(value)
    ? Result.match(DecimalText.decode(value), {
        onFailure: (error) => `${error.message}, got "${value}"`,
        onSuccess: () => message
      })
    : message

// The choices an input takes, when it has a list: a combo's, or the keys of
// a DynamicCombo's options.
const choicesOf = (spec: NodeSpec.InputSpec): Option.Option<ReadonlyArray<NodeSpec.Choice>> =>
  NodeSpec.InputSpec.guards.Combo(spec)
    ? Option.some(spec.options)
    : NodeSpec.InputSpec.guards.DynamicCombo(spec)
      ? Option.some(Array.map(spec.options, (option) => option.key))
      : Option.none()

// Why a value fails its input: missing from its choice list, with the
// choices to offer instead, or failing another check.
const badValue = (input: Checked, name: string, value: unknown, message: string): Problem => {
  const options = choicesOf(input.spec)
  return Option.isSome(options) && isChoice(value)
    ? Problem.cases.UnknownChoice.make({
        name,
        address: input.address,
        value,
        choices: Offered.choicesFor(value, options.value)
      })
    : Problem.cases.BadValue.make({ name, address: input.address, message: messageFor(input, value, message) })
}

// A list as a caller gives one, or as a prompt holds it.
const isList = (value: unknown) => Array.isArray(value) || Predicate.hasProperty(value, "__value__")

// Reads a list as JSON has it, so that one a host takes is taken here too.
const decodeValue = (input: Checked, name: string, value: unknown): Result.Result<unknown, Problem> => {
  if (
    NodeSpec.InputSpec.guards.Combo(input.spec) &&
    FileList.isInputFile(input.spec) &&
    FileList.mayExist(value, input.spec.options)
  ) {
    return Result.succeed(value)
  }
  return Option.match(NodeSpec.valueSchema(input.spec), {
    onNone: () =>
      Result.fail(Problem.cases.NotSettable.make({ name, address: input.address, reason: "it takes no value" })),
    onSome: (schema) =>
      Result.mapError(Schema.decodeUnknownResult(schema)(isList(value) ? JsonValue.asJson(value) : value), (error) =>
        badValue(input, name, value, error.message)
      )
  })
}

// -----------------------------------------------------------------------------
// Reading a workflow
// -----------------------------------------------------------------------------

type Nodes = Readonly<Record<string, ApiNode>>
type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

const decodeNode = Schema.decodeUnknownResult(ApiNode)

// The entries that JSON keeps: a host gets no key whose value is `undefined`.
const present = (record: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Record.filter(record, (value) => Predicate.isNotUndefined(value))

// A node whose class the server has, and the inputs it has with the values it
// holds.
interface KnownNode {
  readonly nodeId: string
  readonly node: ApiNode
  readonly spec: NodeSpec.NodeSpec
  readonly slots: ReadonlyArray<NodeSpec.InputSlot>
}

interface Reading {
  readonly nodes: Nodes
  readonly links: ApiGraph.ApiGraph
  readonly known: ReadonlyArray<KnownNode>
  /** The entries that are no node, then the nodes of a class the server lacks. */
  readonly unreadable: ReadonlyArray<Extract<Problem, { readonly _tag: "MalformedNode" | "UnknownNodeClass" }>>
}

const read = (workflow: ApiWorkflow, specs: Specs): Reading => {
  const [entries, malformed] = Array.separate(
    Array.map(Record.toEntries(present(workflow)), ([nodeId, entry]) =>
      Result.mapBoth(decodeNode(entry), {
        onFailure: ({ message }) => Problem.cases.MalformedNode.make({ nodeId, message }),
        onSuccess: (node) => [nodeId, { ...node, inputs: present(node.inputs) }] as const
      })
    )
  )
  const [known, unknown] = Array.separate(
    Array.map(entries, ([nodeId, node]) =>
      Option.match(Record.get(specs, node.class_type), {
        onNone: () => Result.fail(Problem.cases.UnknownNodeClass.make({ nodeId, classType: node.class_type })),
        onSome: (spec) =>
          Result.succeed<KnownNode>({ nodeId, node, spec, slots: InputSlots.slotsOf(spec.inputs, node.inputs) })
      })
    )
  )
  const nodes = Record.fromEntries(entries)
  return { nodes, links: ApiGraph.fromNodes(nodes), known, unreadable: [...malformed, ...unknown] }
}

// Whether a template can set an input of `node` that is not linked. A
// DynamicCombo stays unsettable: switching its option would leave the old
// option's inputs in the prompt and add none of the new one's. So does an input
// the editor works another out from, which would go stale, and one it fills.
const canSet = (node: ApiNode, slot: NodeSpec.InputSlot): boolean =>
  NodeSpec.takesValue(slot.spec) &&
  !InputSlots.isDynamicCombo(slot) &&
  Option.isNone(EditorInputs.workedOutFrom(node.class_type, slot.name)) &&
  !EditorInputs.givenByEditor(node.class_type, slot.name)

const parametersOf = ({ node, nodeId, slots }: KnownNode): ReadonlyArray<Parameter> =>
  Array.flatMap(slots, (slot) => {
    const value = Option.getOrUndefined(Record.get(node.inputs, slot.name))
    return canSet(node, slot) && !Array.isArray(value)
      ? [
          {
            address: InputNames.addressOf(nodeId, slot.name),
            nodeId,
            input: slot.name,
            classType: node.class_type,
            title: InputNames.titleOf(node),
            names: [],
            required: slot.required,
            value,
            spec: slot.spec
          }
        ]
      : []
  })

const outputNodesOf = (known: ReadonlyArray<KnownNode>): ReadonlyArray<OutputNode> =>
  Array.flatMap(known, ({ node, nodeId, spec }) =>
    spec.outputNode ? [{ nodeId, classType: node.class_type, title: InputNames.titleOf(node) }] : []
  )

// -----------------------------------------------------------------------------
// Checking a node's inputs
// -----------------------------------------------------------------------------

// The problem with an input the class does not declare, if it is a mistake. The
// definition does not say whether a class takes inputs of any name, nor what
// widgets its script adds in the editor, so only a name that reads as a
// misspelling of an input the node leaves out is one, or a name under a dynamic
// input that does not expand into it.
const misnamed = ({ node, nodeId, spec }: KnownNode, input: string): Option.Option<Problem> => {
  if (InputSlots.takes(spec, input)) {
    return Option.none()
  }
  const problem = { nodeId, classType: node.class_type, input }
  if (Array.some(spec.inputs, ({ name }) => String.startsWith(input, `${name}.`))) {
    return Option.some(Problem.cases.UnknownInput.make(problem))
  }
  const names = [...Array.map(spec.inputs, ({ name }) => name), ...EditorInputs.givenTo(node.class_type)]
  const closest = Closest.closest(
    input,
    Array.filter(names, (name) => !Record.has(node.inputs, name)),
    (name) => [name]
  )
  return Array.isReadonlyArrayNonEmpty(closest)
    ? Option.some(Problem.cases.UnknownInput.make({ ...problem, closest }))
    : Option.none()
}

// The problem with a DynamicCombo that holds none of its options' keys:
// ComfyUI then checks none of the option's inputs, and the node fails when it
// runs.
const unknownOption = ({ node, nodeId }: KnownNode, slot: NodeSpec.InputSlot): Option.Option<Problem> => {
  const address = InputNames.addressOf(nodeId, slot.name)
  return Option.flatMap(
    Option.filter(
      Record.get(node.inputs, slot.name),
      (value) => InputSlots.isDynamicCombo(slot) && !Array.isArray(value)
    ),
    (value) => Result.getFailure(decodeValue({ address, spec: slot.spec }, address, value))
  )
}

const inputProblemsOf = (known: KnownNode): ReadonlyArray<Problem> =>
  Array.getSomes([
    ...Array.map(Record.keys(known.node.inputs), (input) => misnamed(known, input)),
    ...Array.map(known.slots, (slot) => unknownOption(known, slot))
  ])

// The required links, lists in a link's place and DynamicCombos that the node
// leaves out (`Template.missing`).
const missingInputsOf = ({ node, nodeId, slots }: KnownNode): Template["missing"] =>
  Array.flatMap(slots, (slot) =>
    slot.required &&
    (NodeSpec.InputSpec.guards.Link(slot.spec) || InputSlots.isDynamicCombo(slot)) &&
    !Record.has(node.inputs, slot.name)
      ? [{ nodeId, classType: node.class_type, input: slot.name }]
      : []
  )

// The inputs that hold a list value which ComfyUI takes for a link, of those
// whose value nothing else checks: links, and what a template cannot set. ComfyUI
// passes over one on an input that the class does not have, or of which it reads
// only the copies (`images.image0`) or rows (`loras.0.lora_name`).
const misreadInputsOf = ({ node, nodeId, slots }: KnownNode): ReadonlyArray<ApiGraph.Malformed> =>
  Array.filterMap(slots, (slot) => {
    const { guards, isAnyOf } = NodeSpec.InputSpec
    const isUnchecked =
      guards.Link(slot.spec) ||
      !(canSet(node, slot) || isAnyOf(["DynamicCombo", "Autogrow", "DynamicGroup"])(slot.spec))
    const list = Option.flatMap(Record.get(node.inputs, slot.name), (value) => ApiGraph.asMisread(value))
    return isUnchecked && Option.isSome(list) ? Result.succeed({ nodeId, input: slot.name }) : Result.failVoid
  })

// -----------------------------------------------------------------------------
// Checking what runs
// -----------------------------------------------------------------------------

/** Something about one node. */
interface OfNode {
  readonly nodeId: string
}

// Whether a run of the output nodes `ends` reads a node: ComfyUI checks and
// runs those and the nodes they read from, and passes over any other, such as a
// loader left on the canvas. When there is no output node to go by, any may.
const readBy = (links: ApiGraph.ApiGraph, ends: ReadonlyArray<string>): ((of: OfNode) => boolean) => {
  const upstream = HashSet.fromIterable(ApiGraph.upstream(links.graph, ends))
  return ({ nodeId }) => Array.isReadonlyArrayEmpty(ends) || HashSet.has(upstream, nodeId)
}

// The output nodes among `ends` that are complete: they read from no node that
// `lacking` is about, and are none themselves. ComfyUI runs those, reports the
// others in its answer, and refuses the workflow only when there are none.
const completeAmong = (
  links: ApiGraph.ApiGraph,
  ends: ReadonlyArray<string>,
  lacking: ReadonlyArray<OfNode>
): ReadonlyArray<string> =>
  Array.filter(ends, (end) => {
    const reads = readBy(links, [end])
    return !Array.some(lacking, (each) => reads(each))
  })

// What a workflow leaves out: the lists in a link's place, which parameters
// set, and what a template cannot set.
interface LeftOut {
  readonly lists: ReadonlyArray<Parameter>
  readonly fixed: Template["missing"]
}

const leftOutOf = (missing: Template["missing"], parameters: ReadonlyArray<Parameter>): LeftOut => {
  const [lists, fixed] = Array.partition(missing, (each) =>
    Result.fromOption(
      Array.findFirst(parameters, ({ address }) => address === InputNames.addressOf(each.nodeId, each.input)),
      () => each
    )
  )
  return { lists, fixed }
}

// What a run of the output nodes `ends` misses, when it leaves none of them
// complete: what a template cannot set, when each misses some of that, and
// otherwise the lists that those miss which do not.
const missedBy = (
  links: ApiGraph.ApiGraph,
  ends: ReadonlyArray<string>,
  { fixed, lists }: LeftOut
): ReadonlyArray<Problem> =>
  Array.match(completeAmong(links, ends, fixed), {
    onEmpty: () => {
      const runs = readBy(links, ends)
      return Array.map(
        Array.filter(fixed, (each) => runs(each)),
        (each) => Problem.cases.MissingInput.make(each)
      )
    },
    onNonEmpty: (able) => {
      const runs = readBy(links, able)
      return Array.isReadonlyArrayNonEmpty(completeAmong(links, able, lists))
        ? []
        : Array.map(
            Array.filter(lists, (each) => runs(each)),
            ({ address }) => Problem.cases.MissingValue.make({ address })
          )
    }
  })

// What ComfyUI would refuse in the links of the nodes that run: lists that
// are no link, links to a node or an output that is not there, loops, and the
// required inputs that a template cannot set, which are `missing`. Those are
// reported only when no checked output node is complete, that is, when each has
// a missing input, a broken link, a loop, or an unknown class on itself or on a
// node it reads from. A broken link is reported even when another output is
// complete, a stricter rule than ComfyUI's, which would run the other outputs
// and list the broken one in its answer.
const linkProblemsOf = (
  { links, nodes, unreadable }: Reading,
  specs: Specs,
  ends: Array.NonEmptyReadonlyArray<string>,
  missing: Template["missing"]
): ReadonlyArray<Problem> => {
  const runs = readBy(links, ends)
  const malformed = Array.filter(links.malformed, (link) => runs(link))
  const missingSources = Array.filter(links.missing, (link) => runs(link))
  const missingOutputs = ApiGraph.missingOutputs(
    nodes,
    specs,
    Array.filter(links.links, (link) => runs(link))
  )
  const loops = Array.filter(ApiGraph.loops(links.graph), (loop) => Array.some(loop, (nodeId) => runs({ nodeId })))
  const complete = completeAmong(links, ends, [
    ...unreadable,
    ...malformed,
    ...missingSources,
    ...missingOutputs,
    ...missing,
    ...Array.map(Array.flatten(loops), (nodeId) => ({ nodeId }))
  ])
  const missed = Array.isReadonlyArrayEmpty(complete) ? Array.filter(missing, (each) => runs(each)) : []
  return [
    ...Array.map(malformed, (link) => Problem.cases.MalformedLink.make(link)),
    ...Array.map(missingSources, (link) => Problem.cases.MissingSource.make(link)),
    ...Array.map(missingOutputs, (link) => Problem.cases.MissingOutput.make(link)),
    ...Array.map(missed, (each) => Problem.cases.MissingInput.make(each)),
    ...Array.map(loops, (loop) => Problem.cases.Loop.make({ nodes: loop }))
  ]
}

const outputNode = (outputs: ReadonlyArray<OutputNode>, name: string): Result.Result<string, Problem> => {
  if (Array.some(outputs, (output) => output.nodeId === name)) {
    return Result.succeed(name)
  }
  const titled = Array.filter(outputs, (output) => output.title === name)
  if (!Array.isReadonlyArrayNonEmpty(titled)) {
    // One name for each output node near it: its title when that is as near
    // as its id and names no other output node (by title or id), otherwise its id.
    const namesOf = (output: OutputNode): ReadonlyArray<string> =>
      Predicate.isUndefined(output.title) ? [output.nodeId] : [output.title, output.nodeId]
    const uniquelyNamed = (output: OutputNode): ReadonlyArray<string> =>
      Array.filter(
        namesOf(output),
        (each) =>
          each === output.nodeId ||
          !Array.some(outputs, (other) => other !== output && (other.title === each || other.nodeId === each))
      )
    const closest = Array.map(
      Closest.closest(name, outputs, (output) => namesOf(output)),
      (output) => Option.getOrElse(Closest.nearestText(name, uniquelyNamed(output)), () => output.nodeId)
    )
    return Result.fail(Problem.cases.UnknownOutput.make({ name, closest }))
  }
  return titled.length === 1
    ? Result.succeed(titled[0].nodeId)
    : Result.fail(Problem.cases.AmbiguousName.make({ name, candidates: Array.map(titled, (output) => output.nodeId) }))
}

/** The output nodes that names mean, by id. */
interface Resolved {
  readonly ids: ReadonlyArray<string>
  readonly problems: ReadonlyArray<Problem>
}

const resolveOutputs = (outputs: ReadonlyArray<OutputNode>, names: ReadonlyArray<string>): Resolved => {
  const [found, problems] = Array.separate(Array.map(names, (name) => outputNode(outputs, name)))
  return { ids: Array.dedupe(found), problems }
}

interface Ends extends Resolved {
  /** The output nodes whose values to check: `ids`, or every one when the names asked for mean none. */
  readonly checked: ReadonlyArray<string>
}

// The output nodes a run asks for: every one when it names none. A run needs
// one, and an empty list asks for none. While something in the workflow could
// not be read (`allRead` is false), that may be the output node that is missing.
const endsOf = (
  outputs: ReadonlyArray<OutputNode>,
  asked: ReadonlyArray<string> | undefined,
  allRead: boolean
): Ends => {
  const all = Array.map(outputs, ({ nodeId }) => nodeId)
  const { ids, problems } = resolveOutputs(outputs, asked ?? all)
  const isNone = asked?.length === 0 || (allRead && Array.isReadonlyArrayEmpty(outputs))
  return {
    ids,
    checked: Array.isReadonlyArrayEmpty(ids) ? all : ids,
    problems: [
      ...(isNone ? [Problem.cases.NoOutputNode.make({})] : []),
      ...Array.filter(problems, (problem) => allRead || !Problem.guards.UnknownOutput(problem))
    ]
  }
}

// -----------------------------------------------------------------------------
// Naming inputs
// -----------------------------------------------------------------------------

// Why a template cannot set an input of `node` that is none of its parameters.
const whyNotSettable = (node: ApiNode, input: string): string => {
  const value = Option.getOrUndefined(Record.get(node.inputs, input))
  if (ApiGraph.isLink(value)) {
    return `it is connected to node ${value[0]}`
  }
  if (Array.some(Record.keys(node.inputs), (name) => String.startsWith(name, `${input}.`))) {
    return "it chooses which other inputs the node has, which a template cannot change yet"
  }
  return Option.match(EditorInputs.workedOutFrom(node.class_type, input), {
    onSome: (other) =>
      `the editor works out the node's ${other} from it when it queues, which a template cannot do yet`,
    onNone: () =>
      EditorInputs.givenByEditor(node.class_type, input)
        ? "the editor fills this input of the node itself"
        : "the server does not say what values it takes"
  })
}

// One name for each parameter near `name`: the nearest of its names, and on a
// tie the first, which is its title form when it has one.
const unknownName = (parameters: ReadonlyArray<Parameter>, name: string): Problem => {
  const namesOf = (parameter: Parameter) => [...parameter.names, parameter.address]
  return Problem.cases.UnknownName.make({
    name,
    closest: Array.getSomes(
      Array.map(
        Closest.closest(name, parameters, (parameter) => namesOf(parameter)),
        (parameter) => Closest.nearestText(name, namesOf(parameter))
      )
    )
  })
}

// Reads the names of a workflow's inputs: the parameter each means, or why
// it means none that can be set.
const resolver =
  (nodes: Nodes, names: InputNames.Names, parameters: ReadonlyArray<Parameter>) =>
  (name: string): Result.Result<Parameter, Problem> =>
    Option.match(Record.get(names, name), {
      onNone: () => Result.fail(unknownName(parameters, name)),
      onSome: (inputs) => {
        const [{ address, input, nodeId }] = inputs
        return inputs.length > 1
          ? Result.fail(
              Problem.cases.AmbiguousName.make({ name, candidates: Array.map(inputs, (each) => each.address) })
            )
          : Result.fromOption(
              Array.findFirst(parameters, (parameter) => parameter.address === address),
              () =>
                Problem.cases.NotSettable.make({
                  name,
                  address,
                  reason: Option.match(Record.get(nodes, nodeId), {
                    onNone: () => "the workflow has no such node",
                    onSome: (node) => whyNotSettable(node, input)
                  })
                })
            )
      }
    })

const takesUpload = (parameter: Parameter): boolean =>
  NodeSpec.InputSpec.guards.Combo(parameter.spec) && parameter.spec.upload !== undefined

/** A value for a parameter, by the name it was given. */
interface Given {
  readonly name: string
  readonly parameter: Parameter
  readonly value: unknown
}

/** Reports every input that more than one name gives a value. */
const conflictsOf = (values: ReadonlyArray<Given>): ReadonlyArray<Problem> =>
  Array.flatMap(Record.toEntries(Array.groupBy(values, ({ parameter }) => parameter.address)), ([address, group]) =>
    group.length > 1 ? [Problem.cases.Conflict.make({ address, names: Array.map(group, ({ name }) => name) })] : []
  )

const withValues = (
  workflow: Nodes,
  values: ReadonlyArray<Pick<Given, "parameter" | "value">>
): Record<string, ApiNode> =>
  Record.map(workflow, (node, nodeId) => {
    const own = Array.filter(values, ({ parameter }) => parameter.nodeId === nodeId)
    return Array.isReadonlyArrayEmpty(own)
      ? node
      : {
          ...node,
          inputs: {
            ...node.inputs,
            ...Record.fromIterableWith(own, ({ parameter, value }) => [parameter.input, value])
          }
        }
  })

// -----------------------------------------------------------------------------
// Constructors
// -----------------------------------------------------------------------------

/**
 * The class types a workflow uses, to know which `NodeSpec`s `make` needs.
 * Entries that are not nodes are skipped; `make` reports them.
 *
 * **Example** (Listing the classes of a workflow, each once)
 *
 * ```ts import.meta.vitest
 * import { Samples } from "effect-comfy/testing"
 * import { Template } from "effect-comfy/workflow"
 *
 * Template.classTypes(Samples.upscale) // => ["LoadImage", "ImageScaleBy", "SaveImage"]
 * ```
 *
 * @since 0.0.0
 * @category constructors
 */
export const classTypes = (workflow: ApiWorkflow): ReadonlyArray<string> =>
  Array.dedupe(
    Array.filterMap(Record.values(workflow), (entry) => Result.map(decodeNode(entry), (node) => node.class_type))
  )

/**
 * How `make` reads a workflow for one run.
 *
 * - `uploading`: names of the inputs a file will be uploaded for, as
 *   `ApplyOptions.uploaded` names them. Their values in the workflow, and
 *   their declared defaults, are not checked against the server's choices:
 *   the upload replaces them, so a workflow saved on a server that had
 *   another image still runs. Names that mean no input taking uploads are
 *   left for `apply` to report.
 * - `outputs`: names of the output nodes the run will ask for, by id or
 *   title, as `outputNodes` reads them. Each name must match one output node
 *   (once every class is known), an empty list fails with `NoOutputNode`, and
 *   only the nodes those read from are checked.
 *   `template.outputs` still lists every output node of the workflow.
 *
 * @since 0.0.0
 * @category constructors
 */
export interface MakeOptions {
  readonly uploading?: ReadonlyArray<string> | undefined
  readonly outputs?: ReadonlyArray<string> | undefined
}

/**
 * Checks a workflow against the node classes in `specs` and lists its
 * parameters and output nodes.
 *
 * It fails with every problem it finds: entries that are not nodes, classes
 * missing from `specs`, inputs a class does not declare, no output node,
 * current values that fail their input's checks (such as a model file the
 * server does not have, or a DynamicCombo key none of its options has),
 * lists that are no link, links to nodes the workflow does not have or to
 * outputs their class does not have, nodes that feed each other in a loop,
 * and settings that name no input, a connected input, or an input another
 * name already means. It does not check that a link's output has the type
 * its input takes.
 *
 * What a node holds is checked when a checked output node (one of all of them,
 * or of those named in `options.outputs`) reads from it, since ComfyUI reads no
 * other: a loader left on the canvas can name a model the server does not have.
 * Its class is checked all the same, as ComfyUI refuses a workflow with any
 * class it lacks.
 *
 * A required link or DynamicCombo left out fails it only when every checked
 * output node misses one or cannot run, on itself or on a node it reads from.
 * ComfyUI runs the output nodes that miss no link and reports the rest when the
 * workflow is queued, so `outputs` lists every output node, complete or not. A
 * list left out in a link's place never does, since `apply` can set it.
 *
 * **Example** (Listing a workflow's parameters and output nodes)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const template = Effect.runSync(Template.make(Samples.upscale, specs))
 *
 * Array.map(template.parameters, (parameter) => parameter.address) // => ["1.image", "2.upscale_method", "2.scale_by", "2.sharpen", "3.filename_prefix", "4.filename_prefix"]
 * Array.map(template.outputs, (output) => output.title) // => ["Big", "Small"]
 * ```
 *
 * **Example** (Reporting every problem at once)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const broken = {
 *   ...Samples.upscale,
 *   "1": { class_type: "LoadImage", inputs: { image: "bird.png" } },
 *   "5": { class_type: "UpscaleModelLoader", inputs: { model_name: "4x.pth" } }
 * }
 * const failure = Effect.runSync(Effect.flip(Template.make(broken, specs)))
 *
 * Array.map(failure.problems, (problem) => problem._tag) // => ["UnknownNodeClass", "UnknownChoice"]
 * ```
 *
 * **Example** (Leaving an image to the file a run uploads)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * // Saved on a server that had bird.png, which this one does not.
 * const elsewhere = { ...Samples.upscale, "1": { class_type: "LoadImage", inputs: { image: "bird.png" } } }
 * const template = Effect.runSync(Template.make(elsewhere, specs, undefined, { uploading: ["1.image"] }))
 * const workflow = Effect.runSync(Template.apply(template, {}, { uploaded: { "1.image": "bird (1).png" } }))
 *
 * workflow["1"]?.inputs["image"] // => "bird (1).png"
 * ```
 *
 * @since 0.0.0
 * @category constructors
 */
export const make: (
  workflow: ApiWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  settings?: Settings,
  options?: MakeOptions
) => Effect.Effect<Template, TemplateInvalid> = Effect.fnUntraced(function* (workflow, specs, settings, options) {
  if (Format.isEditorFormat(workflow)) {
    return yield* new TemplateInvalid({ problems: [Problem.cases.EditorFormat.make({})] })
  }
  const reading = read(workflow, specs)
  const { known, links, nodes, unreadable } = reading
  const outputs = outputNodesOf(known)
  const ends = endsOf(outputs, options?.outputs, Array.isReadonlyArrayEmpty(unreadable))
  const runs = readBy(links, ends.checked)
  const running = Array.filter(known, (node) => runs(node))

  const unnamed = Array.flatMap(known, (node) => parametersOf(node))
  const names = InputNames.make(nodes, unnamed)
  const found = Array.map(unnamed, (parameter): Parameter => ({
    ...parameter,
    names: Option.toArray(InputNames.ownTitledName(names, parameter))
  }))
  const meant = resolver(nodes, names, found)

  // The inputs uploads will set, by any name `apply` takes, a declared one too.
  const declarations = settings?.params ?? {}
  const uploading = Array.flatMap(options?.uploading ?? [], (name) => {
    const input = Option.match(Record.get(declarations, name), { onNone: () => name, onSome: (own) => own.input })
    return Result.match(meant(input), {
      onFailure: () => [],
      onSuccess: (parameter) => (takesUpload(parameter) ? [parameter.address] : [])
    })
  })
  // ComfyUI reads no value of a node that does not run, and an upload replaces
  // its input's: the server need not have either.
  const check = (parameter: Parameter, name: string, value: unknown) =>
    runs(parameter) && !Array.contains(uploading, parameter.address)
      ? decodeValue(parameter, name, value)
      : Result.succeed(value)

  // Each declared name must mean exactly one settable input and must not
  // already mean another one, and its default must pass the input's checks.
  const [declared, badDeclarations] = Array.separate(
    Array.map(Record.toEntries(declarations), ([name, declaration]) =>
      Result.gen(function* () {
        const parameter = yield* meant(declaration.input)
        const others = Array.filter(
          Option.getOrElse(Record.get(names, name), () => []),
          ({ address }) => address !== parameter.address
        )
        if (Array.isReadonlyArrayNonEmpty(others)) {
          const candidates = [parameter.address, ...Array.map(others, ({ address }) => address)]
          return yield* Result.fail(Problem.cases.AmbiguousName.make({ name, candidates }))
        }
        const defaults = Predicate.isUndefined(declaration.default)
          ? []
          : [{ name, parameter, value: yield* check(parameter, name, declaration.default) }]
        return { name, description: declaration.description, parameter, defaults }
      })
    )
  )
  const defaults = Array.flatMap(declared, (each) => each.defaults)
  const defaultOf = (parameter: Parameter) => Array.findFirst(defaults, (given) => given.parameter === parameter)
  const hasDefault = ({ input, nodeId }: ApiGraph.Malformed) =>
    Array.some(defaults, ({ parameter }) => parameter.nodeId === nodeId && parameter.input === input)

  // A value in the workflow is checked unless a declared default replaces it, or
  // ComfyUI does not check it either: it hands one given to a link to the node.
  const badValues = Array.flatMap(found, (parameter) =>
    Predicate.isUndefined(parameter.value) ||
    Option.isSome(defaultOf(parameter)) ||
    NodeSpec.InputSpec.guards.Link(parameter.spec)
      ? []
      : Option.toArray(Result.getFailure(check(parameter, parameter.address, parameter.value)))
  )
  const misread = Array.filter(
    Array.flatMap(running, (node) => misreadInputsOf(node)),
    (each) => !hasDefault(each)
  )
  const missing = Array.filter(
    Array.flatMap(known, (node) => missingInputsOf(node)),
    (each) => !hasDefault(each)
  )
  const { fixed, lists } = leftOutOf(missing, found)
  yield* failIfAny([
    ...unreadable,
    ...Array.flatMap(running, (node) => inputProblemsOf(node)),
    ...ends.problems,
    ...Array.map(misread, (each) => Problem.cases.MalformedLink.make(each)),
    ...Array.match(ends.ids, { onEmpty: () => [], onNonEmpty: (ids) => linkProblemsOf(reading, specs, ids, fixed) }),
    ...badDeclarations,
    // Two declared defaults for one input leave no way to tell which is meant.
    ...conflictsOf(defaults),
    ...badValues
  ])
  // A list is needed when a run that sets all the others misses it.
  const isNeeded = (list: Parameter) =>
    Array.isReadonlyArrayNonEmpty(missedBy(links, ends.ids, { lists: [list], fixed }))
  return {
    workflow: withValues(nodes, defaults),
    settings,
    description: settings?.description,
    parameters: Array.map(found, (parameter): Parameter => {
      const own = Array.filter(declared, (each) => each.parameter === parameter)
      return {
        ...parameter,
        // Settings can also describe an input under the name it has anyway.
        names: Array.union(
          parameter.names,
          Array.map(own, ({ name }) => name)
        ),
        description: Option.getOrUndefined(
          Array.findFirst(own, ({ description }) => Option.fromUndefinedOr(description))
        ),
        required: parameter.required && (!Array.contains(lists, parameter) || isNeeded(parameter)),
        value: Option.match(defaultOf(parameter), { onNone: () => parameter.value, onSome: ({ value }) => value })
      }
    }),
    outputs,
    missing
  }
})

// -----------------------------------------------------------------------------
// Applying values
// -----------------------------------------------------------------------------

/**
 * How `apply` treats inputs the caller does not set.
 *
 * - `randomizeSeeds`: draw a new value from `Random` for every seed that
 *   `values` does not set, within its range and below 2^53, including a
 *   required one the workflow leaves out. A seed is an integer input whose
 *   "control after generate" widget starts at `randomize` (`NodeSpec`'s
 *   `controlMode`), as KSampler's `seed` does; one that starts `fixed`, such
 *   as PrimitiveInt's `value`, keeps its value. Nothing is drawn when a value
 *   is refused. Off by default, so a template runs as saved.
 * - `uploaded`: file names the server gave uploaded files, by the name of
 *   the input each one is for. Only inputs that take uploads (such as
 *   LoadImage's `image`) accept them, and their choice list is not checked,
 *   since it was read before the upload.
 * - `outputs`: names of the output nodes the run will ask for, as
 *   `MakeOptions.outputs` has them. A required value is missed only on the
 *   nodes that those read from; without it, on those any output node reads
 *   from. A link, a list in a link's place or a DynamicCombo is missed only
 *   when none of them can run. For a template made for some of the output
 *   nodes, name those again here and when the workflow is queued: nothing has
 *   checked what the others hold already, such as a wrong value or a link to
 *   no node.
 *
 * @since 0.0.0
 * @category applying
 */
export interface ApplyOptions {
  readonly randomizeSeeds?: boolean | undefined
  readonly uploaded?: Readonly<Record<string, string>> | undefined
  readonly outputs?: ReadonlyArray<string> | undefined
}

// A seed is an integer input whose "control after generate" widget starts at
// `randomize`, so the editor draws it anew after each run. One that starts
// `fixed`, as PrimitiveInt's `value` does, holds a width or a step count as
// often as a seed.
interface Seed extends Parameter {
  readonly spec: Extract<NodeSpec.InputSpec, { readonly _tag: "Int" }>
}

const isSeed = (parameter: Parameter): parameter is Seed =>
  NodeSpec.InputSpec.guards.Int(parameter.spec) &&
  parameter.spec.control &&
  (parameter.spec.controlMode ?? "randomize") === "randomize"

// ComfyUI's seeds go up to 2^64 - 1, past what a JavaScript number holds exactly.
const toSafeInteger = Order.clamp(Order.Number)({
  minimum: Number.MIN_SAFE_INTEGER,
  maximum: Number.MAX_SAFE_INTEGER
})

const randomSeed = (spec: { readonly min?: number | undefined; readonly max?: number | undefined }) =>
  Random.nextIntBetween(toSafeInteger(spec.min ?? 0), toSafeInteger(spec.max ?? Number.MAX_SAFE_INTEGER))

/**
 * Sets values by name and returns the workflow to queue. The template is not
 * changed. A value of `undefined` counts as left out.
 *
 * Each value is checked against its input; it fails with every problem it
 * finds: names that match no input or several, connected inputs, values that
 * fail their checks, two names for one input, and required inputs left
 * without a value.
 *
 * **Example** (Setting values by address, title and declared name)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const template = Effect.runSync(Template.make(Samples.txt2img, specs, { params: { prompt: { input: "6.text" } } }))
 * const workflow = Effect.runSync(Template.apply(template, { prompt: "a dog", "Negative.text": "dark", "3.steps": 25 }))
 *
 * workflow["6"]?.inputs["text"] // => "a dog"
 * workflow["7"]?.inputs["text"] // => "dark"
 * workflow["3"]?.inputs["steps"] // => 25
 * ```
 *
 * **Example** (Reporting every bad name and value at once)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const template = Effect.runSync(Template.make(Samples.txt2img, specs))
 * const failure = Effect.runSync(Effect.flip(Template.apply(template, { steps: 30, "3.cfg": "high" })))
 *
 * Array.map(failure.problems, (problem) => problem._tag) // => ["UnknownName", "BadValue"]
 * ```
 *
 * @since 0.0.0
 * @category applying
 */
export const apply: (
  template: Template,
  values: Readonly<Record<string, unknown>>,
  options?: ApplyOptions
) => Effect.Effect<Record<string, ApiNode>, TemplateInvalid> = Effect.fnUntraced(function* (template, values, options) {
  const { missing, outputs, parameters, workflow } = template
  const meant = resolver(workflow, InputNames.make(workflow, parameters), parameters)
  const given = Array.map(Record.toEntries(present(values)), ([name, value]) =>
    Result.flatMap(meant(name), (parameter) =>
      Result.map(decodeValue(parameter, name, value), (decoded): Given => ({ name, parameter, value: decoded }))
    )
  )
  const files = Array.map(Record.toEntries(options?.uploaded ?? {}), ([name, file]) =>
    Result.flatMap(meant(name), (parameter): Result.Result<Given, Problem> =>
      takesUpload(parameter)
        ? Result.succeed({ name, parameter, value: file })
        : Result.fail(Problem.cases.NotUploadable.make({ name, address: parameter.address }))
    )
  )
  const [set, refused] = Array.separate([...given, ...files])
  // Also when its value is refused: that is what to report then, not that it has none.
  const isGiven = ({ address }: Parameter) =>
    Array.some(set, ({ parameter }) => parameter.address === address) ||
    Array.some(refused, (problem) => Predicate.hasProperty(problem, "address") && problem.address === address)
  // The seeds to draw: those no value sets, unless the workflow left an
  // optional one out.
  const drawing =
    options?.randomizeSeeds === true
      ? Array.filter(
          Array.filter(parameters, (parameter) => isSeed(parameter)),
          (seed) => !isGiven(seed) && (seed.required || Predicate.isNotUndefined(seed.value))
        )
      : []
  const ends = endsOf(outputs, options?.outputs, true)
  const links = ApiGraph.fromNodes(workflow)
  const runs = readBy(links, ends.checked)
  const missingValues = Array.filter(
    parameters,
    (parameter) =>
      parameter.required &&
      Predicate.isUndefined(parameter.value) &&
      !NodeSpec.InputSpec.guards.Link(parameter.spec) &&
      runs(parameter) &&
      !isGiven(parameter) &&
      !Array.some(drawing, (seed) => seed.address === parameter.address)
  )
  const { fixed, lists } = leftOutOf(missing, parameters)
  // One that has a value by now was set by an earlier `apply`, as in `RunTemplate`.
  const unsetLists = Array.filter(lists, (list) => Predicate.isUndefined(list.value) && !isGiven(list))
  yield* failIfAny([
    ...refused,
    ...ends.problems,
    ...conflictsOf(set),
    ...Array.map(missingValues, ({ address }) => Problem.cases.MissingValue.make({ address })),
    ...missedBy(links, ends.checked, { lists: unsetLists, fixed })
  ])
  // Drawn only once the values are known to be good.
  const seeds = yield* Effect.forEach(drawing, (parameter) =>
    Effect.map(randomSeed(parameter.spec), (value) => ({ parameter, value }))
  )
  return withValues(workflow, [...seeds, ...set])
})

/**
 * Reads values typed as text, such as `--set steps=30`, by the type of the
 * input each name means (see `NodeSpec.fromText`). A name that means no
 * single input keeps its text, so `apply` reports the name.
 *
 * **Example** (Reading values typed on a command line)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const template = Effect.runSync(Template.make(Samples.txt2img, specs))
 * const values = Template.valuesFromText(template.parameters, { "3.steps": "25", "Positive.text": "007", seed: "1" })
 *
 * values // => { "3.steps": 25, "Positive.text": "007", seed: "1" }
 * ```
 *
 * @since 0.0.0
 * @category applying
 */
export const valuesFromText = (
  parameters: ReadonlyArray<Parameter>,
  texts: Readonly<Record<string, string>>
): Record<string, unknown> =>
  Record.map(texts, (text, name) =>
    Option.match(InputNames.find(parameters, name), {
      onNone: () => text,
      onSome: (parameter) => NodeSpec.fromText(parameter.spec, text)
    })
  )

/**
 * The node ids of the output nodes named by id or by title, for running only
 * those outputs and what they depend on, or for reading their results out of a
 * run's outputs. It takes a template, or what `DescribeTemplate` answers. It
 * fails with every name that matches no output node, or several.
 *
 * **Example** (Picking output nodes by title or id)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const template = Effect.runSync(Template.make(Samples.upscale, specs))
 *
 * Effect.runSync(Template.outputNodes(template, ["Big", "4"])) // => ["3", "4"]
 * Effect.runSync(Effect.flip(Template.outputNodes(template, ["big"]))).problems // => [{ _tag: "UnknownOutput", name: "big", closest: ["Big"] }]
 * ```
 *
 * @since 0.0.0
 * @category applying
 */
export const outputNodes = (
  template: Pick<Template, "outputs">,
  names: ReadonlyArray<string>
): Effect.Effect<ReadonlyArray<string>, TemplateInvalid> => {
  const { ids, problems } = resolveOutputs(template.outputs, names)
  return Effect.as(failIfAny(problems), ids)
}
