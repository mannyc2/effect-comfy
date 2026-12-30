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
import { type ApiNode, ApiWorkflow } from "./ApiWorkflow.ts"
import * as ApiGraph from "../internal/apiGraph.ts"
import * as Closest from "../internal/closest.ts"
import * as JsonValue from "../internal/jsonValue.ts"
import * as EditorInputs from "../internal/editorInputs.ts"
import * as FileList from "../internal/fileList.ts"
import * as InputNames from "./internal/inputNames.ts"
import * as InputSlots from "./internal/inputSlots.ts"
import * as NodeSpec from "./NodeSpec.ts"
import * as Validation from "../internal/validation.ts"
import { describe as describeProblem, WorkflowProblem } from "./WorkflowProblem.ts"

const { cases } = WorkflowProblem
const isUnclearName = WorkflowProblem.isAnyOf(["UnknownName", "AmbiguousName"])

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
 * `missing` lists the required inputs that the workflow leaves out and no value
 * can be asked for (links, DynamicCombos, a CustomCombo's `choice`), and lists in
 * a link's place. ComfyUI runs the output nodes it can, so `apply` reports them
 * only when each of the output nodes it is asked for needs one.
 *
 * @since 0.0.0
 * @category models
 */
export const Template = Schema.Struct({
  workflow: ApiWorkflow,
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
 * A template, or the values given to it, cannot be used. `problems` lists
 * every problem found, so they can all be fixed in one pass.
 *
 * @since 0.0.0
 * @category errors
 */
export class TemplateInvalid extends Schema.TaggedError<TemplateInvalid, { readonly brand: unique symbol }>()(
  "TemplateInvalid",
  { problems: Schema.NonEmptyArray(WorkflowProblem) }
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

const failIfAny = (problems: ReadonlyArray<WorkflowProblem>): Effect.Effect<void, TemplateInvalid> =>
  Array.isReadonlyArrayNonEmpty(problems) ? Effect.fail(new TemplateInvalid({ problems })) : Effect.void

// -----------------------------------------------------------------------------
// Checking a value
// -----------------------------------------------------------------------------

// Where a problem is, and what the input was called there when that is not its address.
const at = ({ address, classType, input, nodeId }: InputNames.Input, name = address) => ({
  nodeId,
  classType,
  input,
  ...(name === address ? {} : { name })
})

// Reads a value that a parameter is given, called `name`. The preflight's check decides, but for lists: only the
// schema knows those that some links take, and the ones that ComfyUI reads as a link. They are read as JSON has
// them, so that one a host takes is taken here too. `isTaken` says which values are taken though they are not listed.
const decodeValue = (
  parameter: Parameter,
  name: string,
  value: unknown,
  isTaken: Predicate.Predicate<Validation.Miss> = () => false
): Result.Result<unknown, WorkflowProblem> => {
  const { spec } = parameter
  const isList = Array.isArray(Validation.unwrapped(value))
  const given = isList ? JsonValue.asJson(value) : value
  const where = at(parameter, name)
  // The check reads the choices themselves, which leaves the form of a list of them to the schema.
  const form = NodeSpec.InputSpec.guards.Combo(spec) ? { ...spec, unlisted: "any" as const } : spec
  return Option.match(NodeSpec.valueSchema(form), {
    onNone: () => Result.fail(cases.NotSettable.make({ ...where, reason: "it takes no value" })),
    onSome: (schema) =>
      Option.match(
        Validation.valueProblem(where, spec, given, (miss) => (isTaken(miss) ? [] : [Validation.notInList(miss)])),
        {
          onNone: () =>
            Result.orElse(Schema.decodeUnknownResult(schema)(given), (error) =>
              isList || NodeSpec.InputSpec.guards.Link(spec)
                ? Result.fail(cases.BadValue.make({ ...where, message: error.message }))
                : Result.succeed(given)
            ),
          onSome: (problem) => Result.fail(problem)
        }
      )
  })
}

// -----------------------------------------------------------------------------
// Reading a workflow
// -----------------------------------------------------------------------------

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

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
  readonly nodes: ApiWorkflow
  readonly links: ApiGraph.ApiGraph
  readonly known: ReadonlyArray<KnownNode>
  /** The nodes of a class the server lacks. */
  readonly unknown: ReadonlyArray<Extract<WorkflowProblem, { readonly _tag: "UnknownNodeClass" }>>
}

const read = (workflow: ApiWorkflow, specs: Specs): Reading => {
  const nodes = Record.map(workflow, (node): ApiNode => ({ ...node, inputs: present(node.inputs) }))
  const [known, unknown] = Array.separate(
    Array.map(Record.toEntries(nodes), ([nodeId, node]) =>
      Option.match(Record.get(specs, node.class_type), {
        onNone: () => Result.fail(cases.UnknownNodeClass.make({ nodeId, classType: node.class_type })),
        onSome: (spec) =>
          Result.succeed<KnownNode>({ nodeId, node, spec, slots: InputSlots.slotsOf(spec.inputs, node.inputs) })
      })
    )
  )
  return { nodes, links: ApiGraph.fromNodes(nodes), known, unknown }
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

// A name with `#` for each number and for the letter at its end: inputs that differ only in those are a series
// (`lora_1`, `lora_2`; `text_a`, `text_b`), which a class can go on taking past those it declares. `image` is not one
// of `image1`, `image2`.
const seriesOf = (name: string): string => String.replace(name, /\d+|(?<=_)[a-z]$/gi, "#")

// The problem with an input the class does not declare, if it is a mistake. The
// definition does not say whether a class takes inputs of any name, nor what
// widgets its script adds in the editor, so only a name that reads as a
// misspelling of an input the node leaves out is one, or a name under a dynamic
// input that does not expand into it.
const misnamed = ({ node, nodeId, spec }: KnownNode, input: string): Option.Option<WorkflowProblem> => {
  if (InputSlots.takes(spec, input)) {
    return Option.none()
  }
  const problem = { nodeId, classType: node.class_type, input }
  if (Array.some(spec.inputs, ({ name }) => String.startsWith(input, `${name}.`))) {
    return Option.some(cases.UnknownInput.make(problem))
  }
  const names = [...Array.map(spec.inputs, ({ name }) => name), ...EditorInputs.givenTo(node.class_type)]
  const closest = Closest.closest(
    input,
    Array.filter(names, (name) => !Record.has(node.inputs, name) && seriesOf(name) !== seriesOf(input)),
    (name) => [name]
  )
  return Array.isReadonlyArrayNonEmpty(closest)
    ? Option.some(cases.UnknownInput.make({ ...problem, closest }))
    : Option.none()
}

// The required inputs that the node leaves out and no value can be asked for: links, lists in a link's place, and what
// a template cannot set (`Template.missing`). The copies of an Autogrow and the rows of a DynamicGroup stand for it.
const missingInputsOf = ({ node, nodeId, slots }: KnownNode): Template["missing"] => {
  const { guards, isAnyOf } = NodeSpec.InputSpec
  return Array.flatMap(slots, (slot) =>
    slot.required &&
    (guards.Link(slot.spec) || !(canSet(node, slot) || isAnyOf(["Autogrow", "DynamicGroup", "Dynamic"])(slot.spec))) &&
    !Record.has(node.inputs, slot.name)
      ? [{ nodeId, classType: node.class_type, input: slot.name }]
      : []
  )
}

// -----------------------------------------------------------------------------
// Checking what runs
// -----------------------------------------------------------------------------

/** Something about one node. */
interface OfNode {
  readonly nodeId: string
}

// The nodes that a problem is about.
const nodesOf = (problem: WorkflowProblem): ReadonlyArray<OfNode> =>
  WorkflowProblem.guards.Loop(problem)
    ? Array.map(problem.nodes, (nodeId) => ({ nodeId }))
    : "nodeId" in problem
      ? [problem]
      : []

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
): ReadonlyArray<WorkflowProblem> =>
  Array.match(completeAmong(links, ends, fixed), {
    onEmpty: () => {
      const runs = readBy(links, ends)
      return Array.map(
        Array.filter(fixed, (each) => runs(each)),
        (each) => cases.MissingInput.make(each)
      )
    },
    onNonEmpty: (able) => {
      const runs = readBy(links, able)
      return Array.isReadonlyArrayNonEmpty(completeAmong(links, able, lists))
        ? []
        : Array.map(
            Array.filter(lists, (each) => runs(each)),
            (each) => cases.MissingValue.make(at(each))
          )
    }
  })

// What the preflight would report too and `make` does not take from it: it lists the classes that the server lacks
// itself, and what is left out (`Template.missing`, `Parameter.required`), and checks no type of a link.
const isLeftToOthers = WorkflowProblem.isAnyOf([
  "UnknownNodeClass",
  "MissingInput",
  "TooFewCopies",
  "TooFewRows",
  "TypeMismatch"
])

const outputNode = (outputs: ReadonlyArray<OutputNode>, name: string): Result.Result<string, WorkflowProblem> => {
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
    return Result.fail(cases.UnknownOutput.make({ name, closest }))
  }
  return titled.length === 1
    ? Result.succeed(titled[0].nodeId)
    : Result.fail(cases.AmbiguousName.make({ name, candidates: Array.map(titled, (output) => output.nodeId) }))
}

/** The output nodes that names mean, by id. */
interface Resolved {
  readonly ids: ReadonlyArray<string>
  readonly problems: ReadonlyArray<WorkflowProblem>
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
// one, and an empty list asks for none. While the class of a node is unknown
// (`allKnown` is false), that may be the output node that is missing.
const endsOf = (
  outputs: ReadonlyArray<OutputNode>,
  asked: ReadonlyArray<string> | undefined,
  allKnown: boolean
): Ends => {
  const all = Array.map(outputs, ({ nodeId }) => nodeId)
  const { ids, problems } = resolveOutputs(outputs, asked ?? all)
  const isNone = asked?.length === 0 || (allKnown && Array.isReadonlyArrayEmpty(outputs))
  return {
    ids,
    checked: Array.isReadonlyArrayEmpty(ids) ? all : ids,
    problems: [
      ...(isNone ? [cases.NoOutputNode.make({})] : []),
      ...Array.filter(problems, (problem) => allKnown || !WorkflowProblem.guards.UnknownOutput(problem))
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
const unknownName = (parameters: ReadonlyArray<Parameter>, name: string): WorkflowProblem => {
  const namesOf = (parameter: Parameter) => [...parameter.names, parameter.address]
  return cases.UnknownName.make({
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
  (nodes: ApiWorkflow, names: InputNames.Names, parameters: ReadonlyArray<Parameter>) =>
  (name: string): Result.Result<Parameter, WorkflowProblem> =>
    Option.match(Record.get(names, name), {
      onNone: () => Result.fail(unknownName(parameters, name)),
      onSome: (inputs) => {
        const [input] = inputs
        return inputs.length > 1
          ? Result.fail(cases.AmbiguousName.make({ name, candidates: Array.map(inputs, (each) => each.address) }))
          : Result.fromOption(
              Array.findFirst(parameters, (parameter) => parameter.address === input.address),
              () =>
                cases.NotSettable.make({
                  ...at(input, name),
                  reason: Option.match(Record.get(nodes, input.nodeId), {
                    onNone: () => "the workflow has no such node",
                    onSome: (node) => whyNotSettable(node, input.input)
                  })
                })
            )
      }
    })

// The input that a file is given for, by `name`, when it takes one.
const uploadable = (parameter: Parameter, name: string): Result.Result<Parameter, WorkflowProblem> =>
  NodeSpec.InputSpec.guards.Combo(parameter.spec) && parameter.spec.upload !== undefined
    ? Result.succeed(parameter)
    : Result.fail(cases.NotUploadable.make(at(parameter, name)))

/** A value for a parameter, by the name it was given. */
interface Given {
  readonly name: string
  readonly parameter: Parameter
  readonly value: unknown
}

/** Reports every input that more than one name gives a value. */
const conflictsOf = (values: ReadonlyArray<Given>): ReadonlyArray<WorkflowProblem> =>
  Array.flatMap(Record.values(Array.groupBy(values, ({ parameter }) => parameter.address)), (group) =>
    group.length > 1
      ? [
          cases.Conflict.make({
            ...at(group[0].parameter),
            names: Array.map(group, ({ name }) => name)
          })
        ]
      : []
  )

const withValues = (
  workflow: ApiWorkflow,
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
 * How `make` reads a workflow for one run.
 *
 * - `replacing` (since 0.0.14): names of the inputs a value will be given for,
 *   as `apply` takes them. Their values in the workflow, and their declared
 *   defaults, are not checked: the run replaces them, so a workflow saved on a
 *   server that had another model still runs. Name no input that gets none: it
 *   keeps what the workflow holds, unchecked. A name that means no input, or
 *   several, is reported with what else is wrong once every class is known, and
 *   is otherwise left for `apply` to report.
 * - `uploading`: the same for the inputs a file will be uploaded for, as
 *   `ApplyOptions.uploaded` names them.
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
  readonly replacing?: ReadonlyArray<string> | undefined
  readonly uploading?: ReadonlyArray<string> | undefined
  readonly outputs?: ReadonlyArray<string> | undefined
}

/**
 * Checks a workflow against the node classes in `specs` and lists its
 * parameters and output nodes.
 *
 * It fails with every problem it finds: classes missing from `specs`, inputs
 * that read as a mistake, no output node, what `ComfyPreflight` finds wrong with
 * a value or a link (a model file the server does not have, a DynamicCombo key
 * none of its options has, a row past the most, a list that is no link, a link
 * to nothing, a loop), and settings that name no input, a connected input, or an
 * input another name already means. Unlike the preflight, it does not check that
 * a link's output has the type its input takes, and it refuses a link to an
 * output that is not there on an input that the class does not declare, for which
 * ComfyUI runs the node with `None`.
 *
 * An input that its class does not declare reads as a mistake when its name is
 * close to one that the node leaves out, unless the two differ only in a number or
 * a last letter that both have, or is under a dynamic input that does not expand
 * into it. A template carries any other as it is: a custom node can add widgets in
 * the editor, and a class can take inputs of any name, as one that loads a list of
 * LoRAs does (`lora_1`, `lora_2`).
 * ComfyUI ignores those that a class does not take.
 *
 * What a node holds is checked when a checked output node (one of all of them,
 * or of those named in `options.outputs`) reads from it, since ComfyUI reads no
 * other: a loader left on the canvas can name a model the server does not have.
 * Its class is checked all the same, as ComfyUI refuses a workflow with any
 * class it lacks.
 *
 * A required input left out that no value can be asked for (`Template.missing`)
 * fails it only when every checked output node misses one or cannot run, on
 * itself or on a node it reads from.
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
  const { known, links, nodes, unknown } = read(workflow, specs)
  const outputs = outputNodesOf(known)
  const allKnown = Array.isReadonlyArrayEmpty(unknown)
  const ends = endsOf(outputs, options?.outputs, allKnown)
  const runs = readBy(links, ends.checked)
  const running = Array.filter(known, (node) => runs(node))

  const unnamed = Array.flatMap(known, (node) => parametersOf(node))
  const names = InputNames.make(nodes, unnamed)
  const found = Array.map(unnamed, (parameter): Parameter => ({
    ...parameter,
    names: Option.toArray(InputNames.ownTitledName(names, parameter))
  }))
  const meant = resolver(nodes, names, found)

  // The inputs a run gives a value or a file, by any name `apply` takes, a declared one too.
  const declarations = settings?.params ?? {}
  const meantBy = (name: string) =>
    meant(Option.match(Record.get(declarations, name), { onNone: () => name, onSome: ({ input }) => input }))
  const [replaced, wrongNames] = Array.separate([
    ...Array.map(options?.replacing ?? [], (name) => meantBy(name)),
    ...Array.map(options?.uploading ?? [], (name) =>
      Result.flatMap(meantBy(name), (parameter) => uploadable(parameter, name))
    )
  ])
  const isReplaced = ({ input, nodeId }: ApiGraph.Input) =>
    Array.some(replaced, (parameter) => parameter.nodeId === nodeId && parameter.input === input)
  // ComfyUI reads no value of a node that does not run, nor one that the run
  // replaces: the server need not have either.
  const check = (parameter: Parameter, name: string, value: unknown) =>
    runs(parameter) && !isReplaced(parameter) ? decodeValue(parameter, name, value) : Result.succeed(value)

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
          return yield* Result.fail(cases.AmbiguousName.make({ name, candidates }))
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
  const hasDefault = ({ input, nodeId }: ApiGraph.Input) =>
    Array.some(defaults, ({ parameter }) => parameter.nodeId === nodeId && parameter.input === input)

  const held = withValues(nodes, defaults)
  const classes = Record.fromIterableWith(known, ({ node, spec }) => [node.class_type, Validation.fromSpec(spec)])
  // As the preflight finds them, on the nodes that run, and the links to no output of their source on inputs that a
  // class does not declare, for which ComfyUI gives it `None`.
  const wrong = Array.filter(
    Array.union(
      Validation.check(held, (classType) => Record.get(classes, classType), []),
      Array.filter(Validation.linkProblems(held, specs, links), (each) => WorkflowProblem.guards.MissingOutput(each))
    ),
    (problem) =>
      !isLeftToOthers(problem) &&
      Array.some(nodesOf(problem), (each) => runs(each)) &&
      !("input" in problem && isReplaced(problem))
  )
  const missing = Array.filter(
    Array.flatMap(known, (node) => missingInputsOf(node)),
    (each) => !hasDefault(each)
  )
  const { fixed, lists } = leftOutOf(missing, found)
  // Reported only when no checked output node is complete, that is, when each has something missing or wrong or an
  // unknown class on itself or on a node it reads from. What is wrong is reported even when another output is complete,
  // a stricter rule than ComfyUI's, which would run the other outputs and list the broken one in its answer.
  const complete = completeAmong(links, ends.checked, [
    ...unknown,
    ...fixed,
    ...Array.flatMap(wrong, (problem) => nodesOf(problem))
  ])
  const missed = Array.isReadonlyArrayEmpty(complete) ? Array.filter(fixed, (each) => runs(each)) : []
  const problems = [
    ...unknown,
    ...Array.flatMap(running, (each) =>
      Array.getSomes(Array.map(Record.keys(each.node.inputs), (input) => misnamed(each, input)))
    ),
    ...ends.problems,
    ...wrong,
    ...Array.map(missed, (each) => cases.MissingInput.make(each)),
    ...badDeclarations,
    // Two declared defaults for one input leave no way to tell which is meant.
    ...conflictsOf(defaults)
  ]
  // A name that means no input, or several, may be why the value it was to replace is still there.
  const unclear = allKnown ? Array.filter(wrongNames, (problem) => isUnclearName(problem)) : []
  yield* failIfAny(Array.isReadonlyArrayNonEmpty(problems) ? Array.union(problems, unclear) : problems)
  // A list is needed when a run that sets all the others misses it.
  const isNeeded = (list: Parameter) =>
    Array.isReadonlyArrayNonEmpty(missedBy(links, ends.ids, { lists: [list], fixed }))
  return {
    workflow: held,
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
 *   since it was read before the upload. Since 0.0.16 `values` can give such
 *   an input a new file's name too.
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
  /**
   * Refuses a file that is not listed, for `RunTemplate`, which then asks the server for its list again.
   *
   * @internal
   */
  readonly onlyListed?: boolean | undefined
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
 * An input that takes uploads, such as LoadImage's `image`, takes the name of
 * a file that its list lacks (since 0.0.16): it may have been uploaded after
 * the list was read. When it was not, ComfyUI refuses the workflow and names it
 * (`ComfyError.missingInputFiles`).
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
 * Array.map(failure.problems, (problem) => problem._tag) // => ["UnknownName", "WrongKind"]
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
  // The list is as old as the template. ComfyUI looks for the file itself when the workflow is queued.
  const isTaken = ({ files, value }: Validation.Miss) =>
    options?.onlyListed !== true && files === "upload" && FileList.mayBeNew(value)
  const given = Array.map(Record.toEntries(present(values)), ([name, value]) =>
    Result.flatMap(meant(name), (parameter) =>
      Result.map(
        decodeValue(parameter, name, value, (miss) => isTaken(miss)),
        (decoded): Given => ({
          name,
          parameter,
          value: decoded
        })
      )
    )
  )
  const files = Array.map(Record.toEntries(options?.uploaded ?? {}), ([name, file]) =>
    Result.map(
      Result.flatMap(meant(name), (parameter) => uploadable(parameter, name)),
      (parameter): Given => ({ name, parameter, value: file })
    )
  )
  const [set, refused] = Array.separate([...given, ...files])
  // Also when its value is refused: that is what to report then, not that it has none.
  const isGiven = ({ address, input, nodeId }: Parameter) =>
    Array.some(set, ({ parameter }) => parameter.address === address) ||
    Array.some(refused, (problem) => "input" in problem && problem.nodeId === nodeId && problem.input === input)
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
    ...Array.map(missingValues, (parameter) => cases.MissingValue.make(at(parameter))),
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
