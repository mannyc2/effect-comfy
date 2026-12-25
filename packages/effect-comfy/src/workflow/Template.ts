/**
 * Templates: a workflow in ComfyUI's API format whose inputs can be named and
 * set, checked against the server's node definitions.
 *
 * `make` reads a workflow with the `NodeSpec`s of the classes it uses and
 * lists its parameters: every input that takes a value, whether or not it is
 * declared. Optional `Settings` add names, descriptions and defaults on top.
 * `apply` sets values and returns a workflow ready to queue. Both report
 * every problem at once in one `TemplateInvalid`, before anything reaches
 * ComfyUI, which would silently ignore an input name its node does not
 * declare. `inspect` lists the parameters of a workflow that has problems.
 *
 * A parameter answers to its address, `<nodeId>.<input>` (`"6.text"`), to
 * `<title>.<input>` (`"Positive.text"`) when one node has that title, and to
 * the names its settings give it. Names are matched whole, so titles and
 * inputs may contain dots. An address always means its own input: a node
 * titled `2` gives no `2.text` while node 2 has a `text`.
 *
 * Everything here is pure, except that `apply` draws seeds from `Random` when
 * asked to.
 *
 * @since 0.0.0
 */
import { Array, Brand, Effect, HashSet, Option, Order, Predicate, Random, Record, Result, Schema, String } from "effect"
import { ApiNode, type ApiWorkflow } from "./ApiWorkflow.ts"
import * as ApiGraph from "../internal/apiGraph.ts"
import * as Closest from "../internal/closest.ts"
import * as DecimalText from "./internal/decimalText.ts"
import * as EditorInputs from "./internal/editorInputs.ts"
import * as Format from "./internal/format.ts"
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
  default: Schema.optional(Schema.Unknown)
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
 * DynamicGroup itself is not, since it decides which inputs the node has.
 *
 * - `address`: `<nodeId>.<input>`, always unique.
 * - `names`: the other names it answers to: `<title>.<input>` when its node's
 *   title is unique and that is no input's address, and the names its
 *   settings give it.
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
 * @since 0.0.0
 * @category models
 */
export const Template = Schema.Struct({
  workflow: Schema.Record(Schema.String, ApiNode),
  settings: Schema.optional(Settings),
  description: Schema.optional(Schema.String),
  parameters: Schema.Array(Parameter),
  outputs: Schema.Array(OutputNode)
})

/**
 * @since 0.0.0
 * @category models
 */
export type Template = typeof Template.Type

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
export const Choices = Schema.TaggedUnion({
  Closest: { choices: Schema.NonEmptyArray(NodeSpec.Choice) },
  All: { choices: Schema.Array(NodeSpec.Choice) },
  Many: { count: Schema.Int }
})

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

// At most this many choices are listed when none is near the value given.
const MAX_LISTED_CHOICES = 10

/**
 * One thing wrong with a template or with the values given to it.
 *
 * - `EditorFormat`: the file is the editor's format (File → Save), not the API
 *   format (Export (API)). `EditorWorkflow.toApi` converts it.
 * - `BadSettings`: the settings a saved workflow carries are not readable.
 * - `MalformedNode`: a top-level entry is not a node.
 * - `UnknownNodeClass`: the server has no such class (a missing custom node),
 *   or its definition fails there.
 * - `UnknownInput`: the node sets an input its class does not declare, other
 *   than one the editor gives the class itself and sends (SaveGLB's 3D view,
 *   CustomCombo's index and options), which a template carries as it is.
 * - `NoOutputNode`: no node saves or shows a result, so ComfyUI would run
 *   nothing and refuses the workflow. It is not reported while an entry is
 *   not a node or a node's class is unknown, since that one may be an
 *   output node.
 * - `MalformedLink`: an input holds a list that is not a link, the id of a
 *   node and the number of one of its outputs. ComfyUI reads every list as
 *   a link.
 * - `MissingSource`: an input is linked to a node the workflow does not have.
 * - `MissingOutput`: an input is linked to an output that its source node's
 *   class (`sourceClass`) does not have; `outputs` is how many it has.
 * - `MissingInput`: a required input that takes no value a template can set
 *   is missing: a link, a DynamicCombo, or a widget only the editor fills,
 *   such as a 3D viewer's state (`NodeSpec` reads both links and those
 *   widgets as links). ComfyUI runs each output node that is complete,
 *   missing none of these on itself or on a node it reads from, and reports
 *   the rest when the workflow is queued. So these are reported only when no
 *   checked output node (all of them, or those named in `MakeOptions.outputs`)
 *   is complete, on every checked output node and every node one reads from;
 *   ComfyUI never runs another node.
 * - `Loop`: `nodes` feed each other in a loop, which ComfyUI cannot run.
 * - `UnknownName`: a name matches no input; `closest` holds the names nearest
 *   to it.
 * - `AmbiguousName`: a name matches several inputs, listed in `candidates`.
 * - `NotSettable`: the input is connected to another node, takes a
 *   connection rather than a value, is a DynamicCombo, whose option a
 *   template cannot switch yet, or is one the editor gives the class itself,
 *   or works another out from (CustomCombo's choice, which its index follows).
 * - `BadValue`: the value fails the input's checks. For text given to an `Int`
 *   or `Float`, the message says why it reads as no number: `Expected a
 *   decimal number, got "0x10"`.
 * - `UnknownChoice`: the value is not in the input's choice list (such as a
 *   model file the server does not have), or a DynamicCombo holds a key none
 *   of its options has; `choices` holds the choices nearest to it, all of
 *   them when none is near and there are few, or how many there are (see
 *   `Choices`).
 * - `Conflict`: several names set the same input.
 * - `MissingValue`: a required input has no value.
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
  UnknownInput: { nodeId: Schema.String, classType: Schema.String, input: Schema.String },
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

// Text longer than this is cut where a problem's text repeats it, so that a
// long prompt sent to the wrong input does not come back whole.
const MAX_QUOTED = 200

const shortEscapes: Readonly<Record<string, string>> = {
  '"': '\\"',
  "\\": "\\\\",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t"
}

// A character as it is written inside quotes: a quote, a backslash or a
// control character escaped, any other as it is.
const escapeChar = (char: string): string =>
  Option.getOrElse(Record.get(shortEscapes, char), () =>
    Option.match(
      Option.filter(String.charCodeAt(char, 0), (code) => code < 0x20 || code === 0x7f),
      {
        onNone: () => char,
        onSome: (code) => `\\u${String.padStart(code.toString(16), 4, "0")}`
      }
    )
  )

// A choice as it would be written in a workflow: text quoted and escaped (cut
// at `MAX_QUOTED` characters, saying how long it is), numbers bare.
const quote = (value: NodeSpec.Choice): string => {
  if (!Predicate.isString(value)) {
    return `${value}`
  }
  const shown = Array.join(
    Array.map(String.split(String.slice(value, 0, MAX_QUOTED), ""), (char) => escapeChar(char)),
    ""
  )
  return value.length > MAX_QUOTED ? `"${shown}..." (${value.length} characters)` : `"${shown}"`
}

// "Did you mean ...?" with the nearest matches, or `otherwise` when none is near.
const suggest = (closest: ReadonlyArray<NodeSpec.Choice>, otherwise: string): string =>
  Array.isReadonlyArrayNonEmpty(closest)
    ? `Did you mean ${Array.join(
        Array.map(closest, (each) => quote(each)),
        " or "
      )}?`
    : otherwise

// What to do instead of a value that is not one of an input's choices.
const offer: (choices: Choices) => string = Choices.match({
  Closest: ({ choices }) => suggest(choices, ""),
  All: ({ choices }) =>
    Array.match(choices, {
      onEmpty: () => "The server has no choices for it. Add one to the server (such as a model file), then try again.",
      onNonEmpty: (all) =>
        all.length === 1
          ? `Its only choice is ${quote(Array.headNonEmpty(all))}.`
          : `Use one of its choices: ${Array.join(
              Array.map(Array.initNonEmpty(all), (each) => quote(each)),
              ", "
            )} or ${quote(Array.lastNonEmpty(all))}.`
    }),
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
  UnknownInput: ({ classType, input, nodeId }) =>
    `Node ${nodeId} sets "${input}", which ${classType} does not have. Remove it, or update the node to the version that has it.`,
  NoOutputNode: () =>
    "The workflow has no output node, one that saves or shows a result (such as SaveImage or PreviewImage), so ComfyUI would run nothing and refuses it. Add one, linked to the result to keep.",
  MalformedLink: ({ input, nodeId }) => Format.malformedLink(nodeId, input),
  MissingSource: ({ input, nodeId, source }) => Format.missingSource(nodeId, input, source),
  MissingOutput: (link) => Format.missingOutput(link),
  MissingInput: ({ classType, input, nodeId }) =>
    `Node ${nodeId} (${classType}) requires ${input}, which the workflow neither links nor gives a value. Link it to another node's output, or, when the editor fills it (a 3D viewer's state, say), export the workflow from the editor with File > Export (API).`,
  Loop: ({ nodes }) => Format.loop(nodes),
  UnknownName: ({ closest, name }) =>
    `"${name}" names no input of this workflow. ${suggest(closest, "List the parameters to see the names it takes.")}`,
  AmbiguousName: ({ candidates, name }) =>
    `"${name}" could mean ${Array.join(candidates, " or ")}. Use one of those addresses instead.`,
  NotSettable: ({ address, name, reason }) =>
    `"${name}" (${address}) cannot be set: ${reason}. Set an input that takes a value instead.`,
  BadValue: ({ address, message, name }) => `"${name}" (${address}): ${message}. Give it a value the input takes.`,
  UnknownChoice: ({ address, choices, name, value }) =>
    `"${name}" (${address}) is ${quote(value)}, which is not one of the server's choices for it. ${offer(choices)}`,
  Conflict: ({ address, names }) =>
    `${address} is set more than once, by ${Array.join(names, " and ")}. Keep one of them.`,
  MissingValue: ({ address }) => `${address} is required and has no value. Give it one by its address or a name.`,
  NotUploadable: ({ address, name }) =>
    `"${name}" (${address}) does not take an uploaded file. Upload to an image input, or give this one a value.`,
  UnknownOutput: ({ closest, name }) =>
    `"${name}" names no output node of this workflow. ${suggest(closest, "Use the title or id of one of its output nodes.")}`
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
// Descriptions
// -----------------------------------------------------------------------------

/**
 * What a caller needs to set a template's values and read its results: the
 * template without its workflow. `settings` are the ones the template was
 * made with, given or read from a saved workflow. `problems` (since 0.0.8) are
 * what `inspect` found wrong with the workflow, left out when that is nothing.
 *
 * @since 0.0.0
 * @category models
 */
export const Description = Schema.Struct({
  settings: Schema.optional(Settings),
  description: Schema.optional(Schema.String),
  parameters: Schema.Array(Parameter),
  outputs: Schema.Array(OutputNode),
  problems: Schema.optional(Schema.Array(Problem))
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
// Reading a workflow
// -----------------------------------------------------------------------------

const decodeNode = Schema.decodeUnknownResult(ApiNode)

// `<node>.<input>`: the one name that always means one input. A `title.input`
// name has the same shape, so the brand keeps the two apart.
type Address = string & Brand.Brand<"Address">
const Address = Brand.nominal<Address>()

const addressOf = (node: string, input: string): Address => Address(`${node}.${input}`)

// `title.input`, which several nodes can share.
const titledName = (title: string, input: string): string => `${title}.${input}`

// `_meta` is ComfyUI's key, read in this one place.
const titleOf = ({ _meta: meta }: ApiNode): string | undefined => meta?.title

// Whether `input` is one of the dotted names `slot` expands into: one of an
// Autogrow's copies (or an input under one), or any name under another dynamic
// input, whose names depend on the value it holds.
const expandsInto = (slot: NodeSpec.InputSlot, input: string): boolean =>
  NodeSpec.InputSpec.match(slot.spec, {
    Autogrow: ({ names }) =>
      Array.some(
        NodeSpec.autogrowNames(names),
        (name) => input === `${slot.name}.${name}` || String.startsWith(input, `${slot.name}.${name}.`)
      ),
    DynamicCombo: () => String.startsWith(input, `${slot.name}.`),
    DynamicGroup: () => String.startsWith(input, `${slot.name}.`),
    Dynamic: () => String.startsWith(input, `${slot.name}.`),
    Link: () => false,
    Int: () => false,
    Float: () => false,
    String: () => false,
    Boolean: () => false,
    Combo: () => false,
    Opaque: () => false
  })

// An input the workflow sets but its class does not declare. A class with a
// dynamic input accepts the dotted names that input expands into, and the
// editor gives some classes inputs of their own, which it sends.
const isUndeclared = (spec: NodeSpec.NodeSpec, input: string): boolean =>
  !Array.some(spec.inputs, (slot) => slot.name === input) &&
  !Array.contains(spec.hidden, input) &&
  !EditorInputs.givenByEditor(spec.classType, input) &&
  !Array.some(spec.inputs, (slot) => expandsInto(slot, input))

const isChoice = Schema.is(NodeSpec.Choice)

// The choices to offer for `value`: the nearest, or else all of them or how many.
const choicesFor = (value: NodeSpec.Choice, options: ReadonlyArray<NodeSpec.Choice>): Choices =>
  Array.match(
    Closest.closest(`${value}`, options, (choice) => [`${choice}`]),
    {
      onNonEmpty: (nearest) => Choices.cases.Closest.make({ choices: nearest }),
      onEmpty: () =>
        options.length <= MAX_LISTED_CHOICES
          ? Choices.cases.All.make({ choices: options })
          : Choices.cases.Many.make({ count: options.length })
    }
  )

const isNumberInput = NodeSpec.InputSpec.isAnyOf(["Int", "Float"])

// An input a value is checked against: a parameter, or a DynamicCombo, whose
// value `make` checks although a template cannot set it.
interface Checked {
  readonly address: string
  readonly spec: NodeSpec.InputSpec
}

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
const choiceListOf: (spec: NodeSpec.InputSpec) => Option.Option<ReadonlyArray<NodeSpec.Choice>> =
  NodeSpec.InputSpec.match({
    Combo: ({ options }) => Option.some(options),
    DynamicCombo: ({ options }) => Option.some(Array.map(options, (option) => option.key)),
    DynamicGroup: () => Option.none(),
    Autogrow: () => Option.none(),
    Dynamic: () => Option.none(),
    Link: () => Option.none(),
    Int: () => Option.none(),
    Float: () => Option.none(),
    String: () => Option.none(),
    Boolean: () => Option.none(),
    Opaque: () => Option.none()
  })

// Why a value fails its input: missing from its choice list, with the
// choices to offer instead, or failing another check.
const badValue = (input: Checked, name: string, value: unknown, message: string): Problem => {
  const options = choiceListOf(input.spec)
  return Option.isSome(options) && isChoice(value)
    ? Problem.cases.UnknownChoice.make({
        name,
        address: input.address,
        value,
        choices: choicesFor(value, options.value)
      })
    : Problem.cases.BadValue.make({ name, address: input.address, message: messageFor(input, value, message) })
}

const decodeValue = (input: Checked, name: string, value: unknown): Result.Result<unknown, Problem> =>
  Option.match(NodeSpec.valueSchema(input.spec), {
    onNone: () =>
      Result.fail(Problem.cases.NotSettable.make({ name, address: input.address, reason: "it takes no value" })),
    onSome: (schema) =>
      Result.mapError(Schema.decodeUnknownResult(schema)(value), (error) => badValue(input, name, value, error.message))
  })

// Whether the input is a DynamicCombo: the node also has the inputs of the
// option it holds, named under it (`format` and `format.codec`).
const choosesInputs = (inputs: Readonly<Record<string, unknown>>, input: string): boolean =>
  Array.some(Record.keys(inputs), (name) => String.startsWith(name, `${input}.`))

// One input a name can mean.
interface Target {
  readonly address: Address
  readonly node: string
  readonly input: string
}

const targetOf = (node: string, input: string): Target => ({ address: addressOf(node, input), node, input })

// Every input's address: those the workflow sets, and those of the optional
// inputs it leaves out.
const allAddresses = (
  workflow: Readonly<Record<string, ApiNode>>,
  parameters: ReadonlyArray<Parameter>
): HashSet.HashSet<string> =>
  HashSet.fromIterable<string>([
    ...Array.flatMap(Record.toEntries(workflow), ([node, apiNode]) =>
      Array.map(Record.keys(apiNode.inputs), (input) => addressOf(node, input))
    ),
    ...Array.map(parameters, (parameter) => parameter.address)
  ])

// Every name an input answers to, mapped to the inputs it could mean:
// addresses, `title.input` (also for titles shared by several nodes, so
// using one is reported as ambiguous, except when `title.input` is some
// input's address, which always means that input), and the parameters' own
// names.
const nameIndex = (
  workflow: Readonly<Record<string, ApiNode>>,
  parameters: ReadonlyArray<Parameter>,
  addresses: HashSet.HashSet<string> = allAddresses(workflow, parameters)
): Record<string, ReadonlyArray<Target>> => {
  const fromWorkflow = Array.flatMap(Record.toEntries(workflow), ([node, apiNode]) =>
    Array.flatMap(Record.keys(apiNode.inputs), (input) => {
      const title = titleOf(apiNode)
      const target = targetOf(node, input)
      const titled = Predicate.isUndefined(title) ? undefined : titledName(title, input)
      return Predicate.isUndefined(titled) || HashSet.has(addresses, titled)
        ? [[target.address, target] as const]
        : [[target.address, target] as const, [titled, target] as const]
    })
  )
  const fromParameters = Array.flatMap(parameters, (parameter) =>
    Array.map(
      [parameter.address, ...parameter.names],
      (name) => [name, targetOf(parameter.nodeId, parameter.input)] as const
    )
  )
  return Record.map(
    Array.groupBy([...fromWorkflow, ...fromParameters], ([name]) => name),
    (group) =>
      Array.dedupeWith(
        Array.map(group, ([, target]) => target),
        (a, b) => a.address === b.address
      )
  )
}

const takesUpload = (parameter: Parameter): boolean =>
  NodeSpec.InputSpec.guards.Combo(parameter.spec) && parameter.spec.upload !== undefined

const resolve = (
  workflow: Readonly<Record<string, ApiNode>>,
  index: Readonly<Record<string, ReadonlyArray<Target>>>,
  parameters: ReadonlyArray<Parameter>,
  name: string
): Result.Result<Parameter, Problem> => {
  const named = Option.getOrElse(Record.get(index, name), () => [])
  // An address means its own input, whatever a title makes of it: next to a
  // node 2, node 1 titled "2" leaves "2.text" to node 2.
  const candidates = Option.match(
    Array.findFirst(named, (target) => target.address === name),
    {
      onNone: () => named,
      onSome: (target) => [target]
    }
  )
  const [target] = candidates
  if (Predicate.isUndefined(target)) {
    // One name for each parameter near it: the nearest of its names, and on a
    // tie the first, which is its title form when it has one.
    const namesOf = (parameter: Parameter) => [...parameter.names, parameter.address]
    const closest = Array.getSomes(
      Array.map(
        Closest.closest(name, parameters, (parameter) => namesOf(parameter)),
        (parameter) => Closest.nearestText(name, namesOf(parameter))
      )
    )
    return Result.fail(Problem.cases.UnknownName.make({ name, closest }))
  }
  if (candidates.length > 1) {
    return Result.fail(
      Problem.cases.AmbiguousName.make({ name, candidates: Array.map(candidates, (each) => each.address) })
    )
  }
  return Option.match(
    Array.findFirst(parameters, (parameter) => parameter.address === target.address),
    {
      onSome: (parameter) => Result.succeed(parameter),
      onNone: () => {
        const inputs: Readonly<Record<string, unknown>> = Option.match(Record.get(workflow, target.node), {
          onNone: () => ({}),
          onSome: (node) => node.inputs
        })
        const value = Option.getOrUndefined(Record.get(inputs, target.input))
        const classType = Option.match(Record.get(workflow, target.node), {
          onNone: () => "",
          onSome: (node) => node.class_type
        })
        return Result.fail(
          Problem.cases.NotSettable.make({
            name,
            address: target.address,
            reason: ApiGraph.isLink(value)
              ? `it is connected to node ${value[0]}`
              : choosesInputs(inputs, target.input)
                ? "it chooses which other inputs the node has, which a template cannot change yet"
                : Option.match(EditorInputs.workedOutFrom(classType, target.input), {
                    onSome: (other) =>
                      `the editor works out the node's ${other} from it when it queues, which a template cannot do yet`,
                    onNone: () =>
                      EditorInputs.givenByEditor(classType, target.input)
                        ? "the editor gives the node this input and its value itself"
                        : "it takes a connection, not a value"
                  })
          })
        )
      }
    }
  )
}

const decodeRowIndex = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^(?:0|[1-9]\d*)$/u)).pipe(
    Schema.decodeTo(Schema.FiniteFromString.check(Schema.isInt()))
  )
)

// The value `NodeSpec.expandedInputs` needs for `slot`: a DynamicGroup's row
// count from the dotted rows `inputs` holds (`loras.0.lora_name`,
// `loras.1.lora_name`, ..., since the editor never sends the count itself),
// or the slot's own value for a DynamicCombo.
const dynamicValueOf = (slot: NodeSpec.InputSlot, inputs: Readonly<Record<string, unknown>>): unknown => {
  const explicit = Option.getOrUndefined(Record.get(inputs, slot.name))
  if (!NodeSpec.InputSpec.guards.DynamicGroup(slot.spec)) {
    return explicit
  }
  const prefix = `${slot.name}.`
  const indices = Array.filterMap(Record.keys(inputs), (key) => {
    if (!String.startsWith(key, prefix)) {
      return Result.failVoid
    }
    const rest = String.slice(key, prefix.length)
    return Result.fromOption(
      Option.flatMap(String.indexOf(rest, "."), (dot) =>
        dot + 1 < rest.length ? decodeRowIndex(String.slice(rest, 0, dot)) : Option.none()
      ),
      () => undefined
    )
  })
  if (!Array.isReadonlyArrayNonEmpty(indices)) {
    return explicit
  }
  const fromRows = Math.max(slot.spec.min, Array.max(indices, Order.Number) + 1)
  return Predicate.isNumber(explicit) && Number.isFinite(explicit) ? Math.max(fromRows, Math.trunc(explicit)) : fromRows
}

// The inputs `slot` expands into for this node. An Autogrow's copies count
// only when the workflow sets them or ComfyUI requires them, so a template
// offers the copies the workflow uses rather than all a hundred it could.
const expandedOf = (
  slot: NodeSpec.InputSlot,
  inputs: Readonly<Record<string, unknown>>
): ReadonlyArray<NodeSpec.InputSlot> => {
  const expanded = NodeSpec.expandedInputs(slot, dynamicValueOf(slot, inputs))
  return NodeSpec.InputSpec.guards.Autogrow(slot.spec)
    ? Array.filter(expanded, (copy) => copy.required || Record.has(inputs, copy.name))
    : expanded
}

// A node's input slots: its class's own, each DynamicCombo followed by the
// inputs of the option it holds (`format`, `format.codec`, then
// `format.codec.encoding`), each DynamicGroup followed by its rows
// (`loras.0.lora_name`, `loras.1.lora_name`) and each Autogrow by its copies
// (`images.image0`), as ComfyUI expands them to check a prompt.
const slotsOf = (
  slots: ReadonlyArray<NodeSpec.InputSlot>,
  inputs: Readonly<Record<string, unknown>>
): ReadonlyArray<NodeSpec.InputSlot> =>
  Array.flatMap(slots, (slot) => [slot, ...slotsOf(expandedOf(slot, inputs), inputs)])

const isDynamicCombo = (slot: NodeSpec.InputSlot): boolean => NodeSpec.InputSpec.guards.DynamicCombo(slot.spec)

const parametersOf = (
  node: string,
  apiNode: ApiNode,
  spec: NodeSpec.NodeSpec,
  uniqueTitle: boolean
): { readonly parameters: ReadonlyArray<Parameter>; readonly problems: ReadonlyArray<Problem> } => {
  const title = titleOf(apiNode)
  const slots = slotsOf(spec.inputs, apiNode.inputs)
  return {
    problems: [
      ...Array.filterMap(Record.keys(apiNode.inputs), (input) =>
        isUndeclared(spec, input)
          ? Result.succeed(Problem.cases.UnknownInput.make({ nodeId: node, classType: apiNode.class_type, input }))
          : Result.failVoid
      ),
      // A DynamicCombo that holds none of its options' keys: ComfyUI then
      // checks none of the option's inputs, and the node fails when it runs.
      ...Array.filterMap(slots, (slot) => {
        const address = addressOf(node, slot.name)
        return Option.match(Record.get(apiNode.inputs, slot.name), {
          onNone: () => Result.failVoid,
          onSome: (value) =>
            isDynamicCombo(slot) && !Array.isArray(value)
              ? Result.flip(decodeValue({ address, spec: slot.spec }, address, value))
              : Result.failVoid
        })
      })
    ],
    parameters: Array.filterMap(slots, (slot) => {
      const value = Option.getOrUndefined(Record.get(apiNode.inputs, slot.name))
      // A DynamicCombo stays unsettable: switching its option would leave the
      // old option's inputs in the prompt and add none of the new one's. So
      // does an input the editor works another out from, which would go stale.
      if (
        !NodeSpec.takesValue(slot.spec) ||
        isDynamicCombo(slot) ||
        Array.isArray(value) ||
        Option.isSome(EditorInputs.workedOutFrom(apiNode.class_type, slot.name))
      ) {
        return Result.failVoid
      }
      return Result.succeed<Parameter>({
        address: addressOf(node, slot.name),
        nodeId: node,
        input: slot.name,
        classType: apiNode.class_type,
        title,
        names: uniqueTitle && Predicate.isNotUndefined(title) ? [titledName(title, slot.name)] : [],
        required: slot.required,
        value,
        spec: slot.spec
      })
    })
  }
}

// What ComfyUI would refuse in a workflow's links: lists that are no link,
// links to a node or an output that is not there, loops, and required inputs
// that a template cannot set (links and DynamicCombos) that the workflow
// leaves out. ComfyUI checks each targeted output node with the nodes it
// reads from: it runs the outputs that pass and reports the others in its
// answer, and refuses the workflow only when none passes. So a required input
// left out is reported only when no checked output node is complete, that is,
// when each has a missing input, a broken link, a loop, or an unknown class
// on itself or on a node it reads from. A node that no checked output node
// reads from never runs, and is not checked: none of its links is reported, so
// a partial run (`MakeOptions.outputs`) is not refused for a branch it leaves
// out. A broken link on a node that does run is reported even when another
// output is complete, a stricter rule than ComfyUI's, which would run the
// other outputs and list the broken one in its answer.
const linkProblemsOf = (
  nodes: Readonly<Record<string, ApiNode>>,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  ends: ReadonlyArray<string>
): ReadonlyArray<Problem> => {
  const links = ApiGraph.fromNodes(nodes)
  const classOf = (node: string) =>
    Option.flatMap(Record.get(nodes, node), (apiNode) =>
      Option.map(Record.get(specs, apiNode.class_type), (spec) => ({ apiNode, spec }))
    )
  const running = HashSet.fromIterable(ApiGraph.upstream(links.graph, ends))
  const runs = (node: string) => HashSet.has(running, node)
  const malformed = Array.filter(links.malformed, ({ nodeId }) => runs(nodeId))
  const missingSources = Array.filter(links.missing, ({ nodeId }) => runs(nodeId))
  const missingOutputs = Array.map(
    ApiGraph.missingOutputs(
      nodes,
      specs,
      Array.filter(links.links, ({ nodeId }) => runs(nodeId))
    ),
    (missing) => Problem.cases.MissingOutput.make(missing)
  )
  const loops = Array.filter(ApiGraph.loops(links.graph), (loop) => Array.some(loop, (node) => runs(node)))
  const missingInputs = Array.flatMap(Record.keys(nodes), (node) =>
    runs(node)
      ? Option.match(classOf(node), {
          onNone: () => [],
          onSome: ({ apiNode, spec }) =>
            Array.filterMap(slotsOf(spec.inputs, apiNode.inputs), (slot) =>
              slot.required &&
              (NodeSpec.InputSpec.guards.Link(slot.spec) || isDynamicCombo(slot)) &&
              !Record.has(apiNode.inputs, slot.name)
                ? Result.succeed(
                    Problem.cases.MissingInput.make({ nodeId: node, classType: apiNode.class_type, input: slot.name })
                  )
                : Result.failVoid
            )
        })
      : []
  )
  const incomplete = HashSet.fromIterable([
    ...Array.map(missingInputs, ({ nodeId }) => nodeId),
    ...Array.map(links.malformed, ({ nodeId }) => nodeId),
    ...Array.map(links.missing, ({ nodeId }) => nodeId),
    ...Array.map(missingOutputs, ({ nodeId }) => nodeId),
    ...Array.flatten(loops),
    ...Array.filter(Record.keys(nodes), (node) => Option.isNone(classOf(node)))
  ])
  const someComplete = Array.some(ends, (end) =>
    Array.every(ApiGraph.upstream(links.graph, [end]), (node) => !HashSet.has(incomplete, node))
  )
  return [
    ...Array.map(malformed, (link) => Problem.cases.MalformedLink.make(link)),
    ...Array.map(missingSources, (missing) => Problem.cases.MissingSource.make(missing)),
    ...missingOutputs,
    ...(someComplete ? [] : missingInputs),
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

const resolveOutputs = (
  outputs: ReadonlyArray<OutputNode>,
  names: ReadonlyArray<string>
): { readonly ids: ReadonlyArray<string>; readonly problems: ReadonlyArray<Problem> } => {
  const [found, problems] = Array.separate(Array.map(names, (name) => outputNode(outputs, name)))
  return { ids: Array.dedupe(found), problems }
}

const selectOutputs = (
  outputs: ReadonlyArray<OutputNode>,
  requested: ReadonlyArray<string> | undefined,
  allClassesKnown: boolean
): {
  readonly noOutputNode: boolean
  readonly problems: ReadonlyArray<Problem>
  readonly checked: ReadonlyArray<string>
} => {
  if (requested === undefined) {
    return {
      noOutputNode: Array.isReadonlyArrayEmpty(outputs) && allClassesKnown,
      problems: [],
      checked: Array.map(outputs, ({ nodeId }) => nodeId)
    }
  }
  if (Array.isReadonlyArrayEmpty(requested)) {
    return {
      noOutputNode: true,
      problems: [],
      checked: []
    }
  }
  const resolved = resolveOutputs(outputs, requested)
  return {
    noOutputNode: Array.isReadonlyArrayEmpty(outputs) && allClassesKnown,
    problems: Array.filter(resolved.problems, (problem) => allClassesKnown || !Problem.guards.UnknownOutput(problem)),
    checked: resolved.ids
  }
}

/** Reports every input that more than one name gives a value. */
const conflictsOf = (values: ReadonlyArray<{ readonly name: string; readonly parameter: Parameter }>): Array<Problem> =>
  Array.filterMap(Record.toEntries(Array.groupBy(values, ({ parameter }) => parameter.address)), ([target, group]) =>
    group.length > 1
      ? Result.succeed(Problem.cases.Conflict.make({ address: target, names: Array.map(group, ({ name }) => name) }))
      : Result.failVoid
  )

const withValues = (
  workflow: Readonly<Record<string, ApiNode>>,
  values: ReadonlyArray<{ readonly parameter: Parameter; readonly value: unknown }>
): Record<string, ApiNode> =>
  Record.map(workflow, (apiNode, node) => {
    const own = Array.filter(values, ({ parameter }) => parameter.nodeId === node)
    return Array.isReadonlyArrayNonEmpty(own)
      ? {
          ...apiNode,
          inputs: {
            ...apiNode.inputs,
            ...Record.fromEntries(Array.map(own, ({ parameter, value }) => [parameter.input, value] as const))
          }
        }
      : apiNode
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
 * - `applying` (since 0.0.8): names of the inputs that `apply` will be given a
 *   value for, as its `values` name them. Their values in the workflow, and
 *   their declared defaults, are not checked at all: `apply` checks the values
 *   that replace them. Names that mean no input are left for it to report.
 * - `outputs`: names of the output nodes the run will ask for, by id or
 *   title, as `outputNodes` reads them. Each name must match one output node
 *   (once every class is known), an empty list fails with `NoOutputNode`, and
 *   missing required inputs are checked against only those output nodes.
 *   `template.outputs` still lists every output node of the workflow.
 *
 * @since 0.0.0
 * @category constructors
 */
export interface MakeOptions {
  readonly uploading?: ReadonlyArray<string> | undefined
  readonly applying?: ReadonlyArray<string> | undefined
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
 * A required link or DynamicCombo left out fails it only when every checked
 * output node (all of them, or those named in `options.outputs`) misses one
 * or cannot run, on itself or on a node it reads from. ComfyUI runs the
 * output nodes that miss none and reports the rest when the workflow is
 * queued, so `outputs` lists every output node, complete or not.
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
  const { problems, template } = examine(workflow, specs, settings, options)
  yield* failIfAny(problems)
  return template
})

/**
 * Lists a workflow's parameters and output nodes as `make` does, but with what
 * is wrong with it beside them (`Description.problems`) in place of failing: a
 * form can then show the input that holds a model file the server does not
 * have, and offer those it has.
 *
 * Each parameter has the value that would be sent, a wrong one too. A node
 * whose class is missing from `specs` has no parameters, and a setting that
 * names no single input adds nothing.
 *
 * It fails, with the problems `make` would report, only when no entry of the
 * workflow is a node: the workflow is empty, in the editor's format, or no
 * workflow at all.
 *
 * **Example** (Listing the inputs of a workflow whose image the server lacks)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const elsewhere = { ...Samples.upscale, "1": { class_type: "LoadImage", inputs: { image: "bird.png" } } }
 * const description = Effect.runSync(Template.inspect(elsewhere, specs))
 *
 * description.parameters[0]?.value // => "bird.png"
 * Array.map(description.problems ?? [], (problem) => problem._tag) // => ["UnknownChoice"]
 * ```
 *
 * @since 0.0.8
 * @category constructors
 */
export const inspect: (
  workflow: ApiWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  settings?: Settings,
  options?: MakeOptions
) => Effect.Effect<Description, TemplateInvalid> = Effect.fnUntraced(function* (workflow, specs, settings, options) {
  const { problems, template } = examine(workflow, specs, settings, options)
  if (Record.isEmptyReadonlyRecord(template.workflow)) {
    yield* failIfAny(problems)
  }
  return Array.isReadonlyArrayNonEmpty(problems) ? { ...describe(template), problems } : describe(template)
})

// A workflow read as a template, and everything wrong with it. The template is
// ready for `apply` only when that is nothing.
const examine = (
  workflow: ApiWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>,
  settings: Settings | undefined,
  options: MakeOptions | undefined
): { readonly template: Template; readonly problems: ReadonlyArray<Problem> } => {
  if (Format.isEditorFormat(workflow)) {
    return {
      template: { workflow: {}, parameters: [], outputs: [] },
      problems: [Problem.cases.EditorFormat.make({})]
    }
  }
  const decoded = Array.map(Record.toEntries(workflow), ([node, entry]) =>
    Result.mapBoth(decodeNode(entry), {
      onFailure: (error) => Problem.cases.MalformedNode.make({ nodeId: node, message: error.message }),
      onSuccess: (apiNode) => [node, apiNode] as const
    })
  )
  const [entries, malformed] = Array.separate(decoded)
  const nodes = Record.fromEntries(entries)
  const titles = Array.filter(
    Array.map(Record.values(nodes), (apiNode) => titleOf(apiNode)),
    (title) => Predicate.isNotUndefined(title)
  )
  const titleCounts = Record.map(
    Array.groupBy(titles, (title) => title),
    (same) => same.length
  )
  const read = Array.map(Record.toEntries(nodes), ([node, apiNode]) =>
    Option.match(Record.get(specs, apiNode.class_type), {
      onNone: () => ({
        parameters: [],
        problems: [Problem.cases.UnknownNodeClass.make({ nodeId: node, classType: apiNode.class_type })]
      }),
      onSome: (spec) =>
        parametersOf(node, apiNode, spec, Option.contains(Record.get(titleCounts, titleOf(apiNode) ?? ""), 1))
    })
  )
  const outputs = Array.filterMap(Record.toEntries(nodes), ([nodeId, apiNode]) =>
    Option.exists(Record.get(specs, apiNode.class_type), (spec) => spec.outputNode)
      ? Result.succeed({ nodeId, classType: apiNode.class_type, title: titleOf(apiNode) })
      : Result.failVoid
  )
  const allFound = Array.flatMap(read, ({ parameters }) => parameters)
  // Every input's address: those the workflow sets, and those of the
  // optional inputs it leaves out.
  const addresses = allAddresses(nodes, allFound)
  // A title can make `title.input` another input's address (node 1 titled
  // "2" next to node 2): the address means that input, so it is no name of
  // this one.
  const found = Array.map(allFound, (parameter): Parameter => ({
    ...parameter,
    names: Array.filter(parameter.names, (name) => !HashSet.has(addresses, name))
  }))
  const index = nameIndex(nodes, found, addresses)
  // The inputs with these names, by any name `apply` takes, a declared one too.
  const named = (names: ReadonlyArray<string>): ReadonlyArray<Parameter> =>
    Array.getSuccesses(
      Array.map(names, (name) => {
        const declaration = Record.get(settings?.params ?? {}, name)
        return resolve(
          nodes,
          index,
          found,
          Option.match(declaration, { onNone: () => name, onSome: ({ input }) => input })
        )
      })
    )
  // The inputs that uploads and `apply`'s values will set.
  const replaced = Array.map(
    [
      ...Array.filter(named(options?.uploading ?? []), (parameter) => takesUpload(parameter)),
      ...named(options?.applying ?? [])
    ],
    (parameter) => parameter.address
  )
  // A value that will be replaced is not checked: the server need not have it.
  const check = (parameter: Parameter, name: string, value: unknown) =>
    Array.contains(replaced, parameter.address) ? Result.succeed(value) : decodeValue(parameter, name, value)

  // Each declared name must mean exactly one settable input, must not
  // already mean another one, and its default must pass the input's checks
  // unless it will be replaced.
  const declared = Array.map(Record.toEntries(settings?.params ?? {}), ([name, declaration]) =>
    Result.flatMap(resolve(nodes, index, found, declaration.input), (parameter) => {
      const others = Array.filterMap(
        Option.getOrElse(Record.get(index, name), () => []),
        (target) => (target.address === parameter.address ? Result.failVoid : Result.succeed(target.address))
      )
      if (Array.isReadonlyArrayNonEmpty(others)) {
        return Result.fail(Problem.cases.AmbiguousName.make({ name, candidates: [parameter.address, ...others] }))
      }
      const checked = Predicate.hasProperty(declaration, "default")
        ? Option.some(check(parameter, name, declaration.default))
        : Option.none()
      return Result.succeed({
        name,
        declaration,
        parameter,
        value: Option.flatMap(checked, (each) => Result.getSuccess(each)),
        problem: Option.flatMap(checked, (each) => Result.getFailure(each))
      })
    })
  )
  const declarations = Array.getSuccesses(declared)
  const badDeclarations = Array.getSomes(
    Array.map(declared, (each) =>
      Result.match(each, {
        onFailure: (problem): Option.Option<Problem> => Option.some(problem),
        onSuccess: ({ problem }) => problem
      })
    )
  )
  const defaults = Array.filterMap(declarations, ({ name, parameter, value }) =>
    Option.match(value, {
      onNone: () => Result.failVoid,
      onSome: (given) => Result.succeed({ name, parameter, value: given })
    })
  )
  // Two declared defaults for one input leave no way to tell which is meant.
  const conflicts = conflictsOf(defaults)
  const defaultOf = (parameter: Parameter) =>
    Array.findFirst(defaults, (entry) =>
      entry.parameter.address === parameter.address ? Option.some(entry.value) : Option.none()
    )
  const parameters = Array.map(found, (parameter): Parameter => {
    const own = Array.filter(declarations, (entry) => entry.parameter.address === parameter.address)
    return {
      ...parameter,
      // Settings can also describe an input under the name it has anyway.
      names: Array.union(
        parameter.names,
        Array.map(own, ({ name }) => name)
      ),
      description: Option.getOrUndefined(
        Array.findFirst(own, ({ declaration }) => Option.fromUndefinedOr(declaration.description))
      ),
      // A default that fails its checks is what would be sent all the same.
      value: Option.match(
        Array.findFirst(own, ({ declaration, problem }) => Option.as(problem, declaration.default)),
        {
          onNone: () => Option.getOrElse(defaultOf(parameter), () => parameter.value),
          onSome: (value) => value
        }
      )
    }
  })
  // A value in the workflow is checked unless a declared default replaces it.
  const badValues = Array.filterMap(found, (parameter) =>
    Predicate.isUndefined(parameter.value) || Option.isSome(defaultOf(parameter))
      ? Result.failVoid
      : Result.flip(check(parameter, parameter.address, parameter.value))
  )
  // ComfyUI refuses a workflow with no output node. An entry that is no node,
  // or a node whose class is unknown, may be one.
  const allClassesKnown =
    Array.isReadonlyArrayEmpty(malformed) &&
    Array.every(Record.values(nodes), (apiNode) => Record.has(specs, apiNode.class_type))
  const targetOutputs = selectOutputs(outputs, options?.outputs, allClassesKnown)
  return {
    template: {
      workflow: withValues(nodes, defaults),
      settings,
      description: settings?.description,
      parameters,
      outputs
    },
    problems: [
      ...malformed,
      ...Array.flatMap(read, ({ problems }) => problems),
      ...(targetOutputs.noOutputNode ? [Problem.cases.NoOutputNode.make({})] : []),
      ...targetOutputs.problems,
      ...linkProblemsOf(nodes, specs, targetOutputs.checked),
      ...badDeclarations,
      ...conflicts,
      ...badValues
    ]
  }
}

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
 *
 * @since 0.0.0
 * @category applying
 */
export interface ApplyOptions {
  readonly randomizeSeeds?: boolean | undefined
  readonly uploaded?: Readonly<Record<string, string>> | undefined
}

// A seed is an integer input whose "control after generate" widget starts at
// `randomize`, so the editor draws it anew after each run. One that starts
// `fixed`, as PrimitiveInt's `value` does, holds a width or a step count as
// often as a seed.
const seedSpec = (parameter: Parameter) =>
  NodeSpec.InputSpec.guards.Int(parameter.spec) &&
  parameter.spec.control &&
  (parameter.spec.controlMode ?? "randomize") === "randomize"
    ? Result.succeed(parameter.spec)
    : Result.failVoid

// ComfyUI's seeds go up to 2^64 - 1, past what a JavaScript number holds exactly.
const toSafeInteger = Order.clamp(Order.Number)({
  minimum: Number.MIN_SAFE_INTEGER,
  maximum: Number.MAX_SAFE_INTEGER
})

const randomSeed = (spec: { readonly min?: number | undefined; readonly max?: number | undefined }) =>
  Random.nextIntBetween(toSafeInteger(spec.min ?? 0), toSafeInteger(spec.max ?? Number.MAX_SAFE_INTEGER))

/**
 * Sets values by name and returns the workflow to queue. The template is not
 * changed.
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
  const index = nameIndex(template.workflow, template.parameters)
  const given = Array.map(Record.toEntries(values), ([name, value]) =>
    Result.flatMap(resolve(template.workflow, index, template.parameters, name), (parameter) =>
      Result.map(decodeValue(parameter, name, value), (decoded) => ({ name, parameter, value: decoded }))
    )
  )
  const files = Array.map(Record.toEntries(options?.uploaded ?? {}), ([name, file]) =>
    Result.flatMap(resolve(template.workflow, index, template.parameters, name), (parameter) =>
      takesUpload(parameter)
        ? Result.succeed({ name, parameter, value: file })
        : Result.fail(Problem.cases.NotUploadable.make({ name, address: parameter.address }))
    )
  )
  const [set, unknown] = Array.separate([...given, ...files])
  const conflicts = conflictsOf(set)
  const isSet = (parameter: Parameter) => Array.some(set, (entry) => entry.parameter.address === parameter.address)
  // The seeds to draw: those no value sets, unless the workflow left an
  // optional one out. A required seed the workflow leaves out is not missing
  // when one is drawn for it.
  const drawing =
    options?.randomizeSeeds === true
      ? Array.filterMap(template.parameters, (parameter) =>
          isSet(parameter) || (!parameter.required && Predicate.isUndefined(parameter.value))
            ? Result.failVoid
            : Result.map(seedSpec(parameter), (spec) => ({ parameter, spec }))
        )
      : []
  const missing = Array.filterMap(template.parameters, (parameter) =>
    parameter.required &&
    Predicate.isUndefined(parameter.value) &&
    !isSet(parameter) &&
    !Array.some(drawing, (seed) => seed.parameter.address === parameter.address)
      ? Result.succeed(Problem.cases.MissingValue.make({ address: parameter.address }))
      : Result.failVoid
  )
  yield* failIfAny([...unknown, ...conflicts, ...missing])
  // Drawn only once the values are known to be good.
  const seeds = yield* Effect.forEach(drawing, ({ parameter, spec }) =>
    Effect.map(randomSeed(spec), (value) => ({ parameter, value }))
  )
  return withValues(template.workflow, [...seeds, ...set])
})

// The parameter a name means, as `apply` reads it: the one at that address,
// or else the only one with that name.
const meaning = (parameters: ReadonlyArray<Parameter>, name: string): Option.Option<Parameter> => {
  const atAddress = Array.filter(parameters, (parameter) => parameter.address === name)
  const meant = Array.isReadonlyArrayNonEmpty(atAddress)
    ? atAddress
    : Array.filter(parameters, (parameter) => Array.contains(parameter.names, name))
  return meant.length === 1 ? Array.head(meant) : Option.none()
}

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
    Option.match(meaning(parameters, name), {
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
