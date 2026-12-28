/**
 * What can be wrong with a workflow, in one type for everything that checks one:
 * `Template`, `ComfyPreflight`, `Graph.validate`, `EditorWorkflow` and
 * `GraphCodegen`. A problem says where it is (the node's id and class, and the
 * input) and holds what it takes to fix it, and `describe` puts it in words.
 *
 * @since 0.0.13
 */
import { Array, Effect, Formatter, Option, Predicate, Record, Schema, String } from "effect"
import * as ApiGraph from "../internal/apiGraph.ts"
import * as JsonValue from "../internal/jsonValue.ts"
import { listed } from "../internal/listed.ts"
import * as NodeSpec from "./NodeSpec.ts"

/**
 * The choices offered in place of a value that is not one of an input's:
 *
 * - `Closest`: the choices nearest to the value.
 * - `All`: none is near, so every one of the input's choices, when there are
 *   ten or fewer. It is empty when the server lists none (a model folder with
 *   no file in it, say).
 * - `Many`: none is near and there are more than ten; `count` says how many.
 *
 * @since 0.0.13
 * @category models
 */
export const Choices = Schema.TaggedUnion({
  Closest: { choices: Schema.NonEmptyArray(NodeSpec.Choice) },
  All: { choices: Schema.Array(NodeSpec.Choice) },
  Many: { count: Schema.Int }
})

/**
 * @since 0.0.13
 * @category models
 */
export type Choices = typeof Choices.Type

const Node = { nodeId: Schema.String, classType: Schema.String }

const Input = { ...Node, input: Schema.String }

// `name` is what the input was called where the value was given, when that is not its address.
const Named = { ...Input, name: Schema.optional(Schema.String) }

// The names nearest to one that matches nothing.
const Nearest = Schema.Array(Schema.String).pipe(Schema.withConstructorDefault(Effect.succeed([])))

/**
 * One thing wrong with a workflow, or with the values a template is given.
 * `nodeId` is the id the node has in the API format (`"12:5"` inside a
 * subgraph), and `input` the name the workflow has for the input
 * (`images.image1`, `loras.0.strength`).
 *
 * A node and its class:
 *
 * - `UnknownNodeClass`: there is no such class (a custom node the server lacks),
 *   or its definition fails there. `closest` holds the class names nearest to
 *   it, where the check knows them all.
 * - `NoOutputNode`: no node saves or shows a result, so ComfyUI would run
 *   nothing and refuses the workflow. It is not reported while a node's class
 *   is unknown, since that one may be an output node.
 * - `Loop`: `nodes` feed each other in a loop, which ComfyUI cannot run.
 *
 * Links:
 *
 * - `MalformedLink`: an input holds a list that is not a link, the id of a
 *   node and the number of one of its outputs, and ComfyUI reads it as one: any
 *   list, or a list value (`{ "__value__": [...] }`) of one text and one number.
 * - `MissingSource`: an input is linked to a node the workflow does not have.
 * - `MissingOutput`: an input is linked to an output that its source node's
 *   class (`sourceClass`) does not have; `outputs` is how many it has.
 * - `TypeMismatch`: a link to an output of a type the input does not take.
 *   `Template` does not report it.
 *
 * Inputs and their values:
 *
 * - `MissingInput`: a required input is neither linked nor given a value.
 *   `Template` reports only one that it cannot set, and only when no output node
 *   can run without it (see `Template.make`).
 * - `UnknownInput`: the node sets an input its class does not have. ComfyUI
 *   ignores it, so `Template` reports only what reads as a mistake (see
 *   `Template.make`), and `EditorWorkflow` what the editor would not send.
 * - `WrongKind`: a value of another kind than the input's `type` takes: not a
 *   number for an `INT` or a `FLOAT`, not text for a `STRING`, not `true` or
 *   `false` for a `BOOLEAN`, not a choice for a `COMBO`, or anything but one
 *   of its keys (a link, say) for a DynamicCombo (`COMFY_DYNAMICCOMBO_V3`).
 * - `NotInteger`: a number with a fraction for an `INT`.
 * - `BelowMin`, `AboveMax`: a number past the input's `min` or `max`.
 * - `UnknownChoice`: a value that is not one of a combo's choices; `choices`
 *   holds what to offer instead.
 * - `UnknownOption`: a DynamicCombo holds a key that none of its options has.
 * - `TooFewCopies`: an Autogrow is given fewer than the `min` copies its
 *   template requires; `missing` names those left out.
 * - `TooFewRows`, `TooManyRows`: a DynamicGroup has fewer rows than its `min`,
 *   or a row numbered `max` or more.
 * - `UnknownRowInput`: a name under a DynamicGroup that is no
 *   `<group>.<row>.<field>` of it.
 *
 * What only a server can say (`ComfyPreflight`):
 *
 * - `MissingModel`: a loader names a model file the server's list for it does
 *   not hold; `choices` holds the nearest it does, and `folder` the server's
 *   model folder whose files the list holds, when one does.
 * - `MissingInputFile`: an input the editor uploads to (`LoadImage`'s image)
 *   names a file the server's input folder does not hold.
 *
 * A template's settings and the values it is given (`Template`):
 *
 * - `BadSettings`: the settings a saved workflow carries are not readable.
 * - `UnknownName`: a name matches no input; `closest` holds the names nearest
 *   to it.
 * - `AmbiguousName`: a name matches several inputs, or several output nodes,
 *   listed in `candidates`.
 * - `UnknownOutput`: a name matches no output node; `closest` holds the ids
 *   and titles nearest to it.
 * - `NotSettable`: the input is connected to another node, takes a
 *   connection rather than a value, is a DynamicCombo, whose option a
 *   template cannot switch yet, or is one the editor fills itself, or works
 *   another out from (CustomCombo's choice, which its index follows).
 * - `BadValue`: a list for a link that takes one (`BOUNDING_BOXES`, `COLORS`,
 *   `ARRAY`) or for a combo of several choices is not one it can hold, or a
 *   value that is no list is wrapped as one (`{ "__value__": 5 }`): `message`
 *   says why.
 * - `Conflict`: several `names` set the same input.
 * - `MissingValue`: a required input that takes a value has none, or none of the
 *   output nodes can run without this list in a link's place, or another one
 *   that is reported.
 * - `NotUploadable`: a file was given for an input that does not take uploads.
 *
 * Between the editor's format and the others (`EditorWorkflow`):
 *
 * - `Malformed`: the file is not a readable editor-format workflow, or a
 *   subgraph in it contains itself.
 * - `GroupNodes`: the workflow uses legacy group nodes. Opening and saving
 *   it in the editor turns them into subgraphs.
 * - `WidgetsMismatch`: the node saved `actual` widget values where its class
 *   has `expected`, so they cannot be matched to inputs (the class changed
 *   since the workflow was saved, or a custom node adds widgets). As in the
 *   editor, a save with fewer values is fine when the widgets it lacks have
 *   defaults, and values past the widgets of one of ComfyUI's classes are
 *   skipped. Past those of a custom node's class, only `null`s are, as its
 *   script's display widgets save them.
 * - `QueueTimeValue`: the editor would rewrite this value when it queues
 *   the workflow, so sending it as saved would run something else.
 * - `Unresolved`: a linked input could not be followed to its source.
 * - `EditorOnlyClass`: the class has the name of one of `VirtualNodes`', an
 *   editor-only class that replaces the server's in the editor and is never
 *   queued.
 * - `Unplaceable`: the editor cannot hold the input as the workflow gives
 *   it, for `reason`: a value for an input that is only a socket, a link to
 *   a widget that has no socket, or a value other than the one the editor
 *   sends for a widget of its own.
 *
 * `name`, where a problem has one, is what the caller or the settings called the
 * input. It is left out when that is its address, `<nodeId>.<input>`.
 *
 * @since 0.0.13
 * @category models
 */
export const WorkflowProblem = Schema.TaggedUnion({
  UnknownNodeClass: { ...Node, closest: Nearest },
  NoOutputNode: {},
  Loop: { nodes: Schema.NonEmptyArray(Schema.String) },
  MalformedLink: Input,
  MissingSource: { ...Input, source: Schema.String },
  MissingOutput: {
    ...Input,
    source: Schema.String,
    sourceClass: Schema.String,
    slot: Schema.Int,
    outputs: Schema.Int
  },
  TypeMismatch: {
    ...Input,
    source: Schema.String,
    sourceClass: Schema.String,
    slot: Schema.Int,
    received: Schema.String,
    expected: Schema.String
  },
  MissingInput: Input,
  UnknownInput: { ...Input, closest: Nearest },
  WrongKind: { ...Named, type: Schema.String, value: JsonValue.JsonValue },
  NotInteger: { ...Named, value: Schema.Finite },
  BelowMin: { ...Named, value: Schema.Finite, min: Schema.Finite },
  AboveMax: { ...Named, value: Schema.Finite, max: Schema.Finite },
  UnknownChoice: { ...Named, value: NodeSpec.Choice, choices: Choices },
  UnknownOption: { ...Named, value: Schema.String, choices: Choices },
  TooFewCopies: { ...Input, min: Schema.Int, missing: Schema.NonEmptyArray(Schema.String) },
  TooFewRows: { ...Input, rows: Schema.Int, min: Schema.Int },
  TooManyRows: { ...Input, row: Schema.Int, max: Schema.Int },
  UnknownRowInput: { ...Input, group: Schema.String, fields: Schema.Array(Schema.String) },
  MissingModel: { ...Input, file: Schema.String, choices: Choices, folder: Schema.optional(Schema.String) },
  MissingInputFile: { ...Input, file: Schema.String, choices: Choices },
  BadSettings: { message: Schema.String },
  UnknownName: { name: Schema.String, closest: Nearest },
  AmbiguousName: { name: Schema.String, candidates: Schema.Array(Schema.String) },
  UnknownOutput: { name: Schema.String, closest: Nearest },
  NotSettable: { ...Named, reason: Schema.String },
  BadValue: { ...Named, message: Schema.String },
  Conflict: { ...Input, names: Schema.Array(Schema.String) },
  MissingValue: Input,
  NotUploadable: Named,
  Malformed: { message: Schema.String },
  GroupNodes: {},
  WidgetsMismatch: { ...Node, expected: Schema.Int, actual: Schema.Int },
  QueueTimeValue: { ...Input, reason: Schema.String },
  Unresolved: { ...Input, reason: Schema.String },
  EditorOnlyClass: Node,
  Unplaceable: { ...Input, reason: Schema.String }
})

/**
 * @since 0.0.13
 * @category models
 */
export type WorkflowProblem = typeof WorkflowProblem.Type

/**
 * The union's own functions, to tell its cases apart: `match` takes a function
 * for each, `matchOrElse` for some, and `guards` and `isAnyOf` narrow.
 *
 * @since 0.0.13
 * @category matching
 */
export const { cases, guards, isAnyOf, match, matchOrElse } = WorkflowProblem

// Text longer than this is cut where a problem's text repeats it, so that a long
// prompt sent to the wrong input does not come back whole.
const MAX_QUOTED = 200

// A value as a workflow would hold it, cut when it is long.
const shown = (value: unknown): string => {
  const text = Formatter.format(value, { ignoreToString: true })
  return text.length > MAX_QUOTED ? `${String.slice(text, 0, MAX_QUOTED)}... (${text.length} characters)` : text
}

const eitherOf = (values: ReadonlyArray<unknown>): string =>
  listed(
    Array.map(values, (value) => shown(value)),
    "or"
  )

const suggest = (closest: ReadonlyArray<unknown>, otherwise: string): string =>
  Array.isReadonlyArrayNonEmpty(closest) ? `Did you mean ${eitherOf(closest)}?` : otherwise

const offer: (choices: Choices) => string = Choices.match({
  Closest: ({ choices }) => suggest(choices, ""),
  All: ({ choices }) =>
    choices.length === 0
      ? "It has no choices: when they are files, such as models, the server has none."
      : choices.length === 1
        ? `Its only choice is ${eitherOf(choices)}.`
        : `Use one of ${eitherOf(choices)}.`,
  Many: ({ count }) => `None of its ${count} choices is near it.`
})

const DYNAMIC_COMBO = "COMFY_DYNAMICCOMBO_V3"

const kinds: Readonly<Record<string, string>> = {
  INT: "a whole number",
  FLOAT: "a number",
  STRING: "text",
  BOOLEAN: "true or false",
  COMBO: "one of its choices",
  [DYNAMIC_COMBO]: "the key of one of its options"
}

const node = (of: { readonly nodeId: string; readonly classType: string }): string =>
  `Node ${of.nodeId} (${of.classType})`

const place = (of: {
  readonly nodeId: string
  readonly classType: string
  readonly input: string
  readonly name?: string | undefined
}): string => `${node(of)}'s ${of.input}${of.name === undefined ? "" : ` ("${of.name}")`}`

/**
 * What is wrong, and what to do about it.
 *
 * **Example** (Saying what is wrong with a workflow)
 *
 * ```ts import.meta.vitest
 * import { WorkflowProblem } from "effect-comfy/workflow"
 *
 * const problem = WorkflowProblem.cases.AboveMax.make({
 *   nodeId: "3",
 *   classType: "KSampler",
 *   input: "denoise",
 *   value: 1.5,
 *   max: 1
 * })
 *
 * WorkflowProblem.describe(problem) // => "Node 3 (KSampler)'s denoise is 1.5, above its maximum of 1. Give it 1 or less."
 * ```
 *
 * @since 0.0.13
 * @category describing
 */
export const describe: (problem: WorkflowProblem) => string = WorkflowProblem.match({
  UnknownNodeClass: ({ classType, closest, nodeId }) =>
    `Node ${nodeId} is a ${classType}, which the server does not have. ${suggest(
      closest,
      `Install the custom node that provides it, or remove node ${nodeId}. If it is installed, ComfyUI's log says why it does not work, or the classes that comfy codegen wrote are older than it.`
    )}`,
  NoOutputNode: () =>
    "The workflow has no output node, one that saves or shows a result (such as SaveImage or PreviewImage), so ComfyUI would run nothing and refuses it. Add one, linked to the result to keep.",
  Loop: ({ nodes }) =>
    `${nodes.length === 1 ? `Node ${nodes[0]} feeds itself` : `Nodes ${Array.join(nodes, ", ")} feed each other`} in a loop, which ComfyUI cannot run. Remove one of the links.`,
  MalformedLink: (at) =>
    `${place(at)} holds a list that is not a link, and ComfyUI reads it as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0]. A list value is sent as { "__value__": [...] }, but for one text and one number, which ComfyUI reads as a link even there: write that number as text.`,
  MissingSource: ({ source, ...at }) =>
    `${place(at)} is linked to node ${source}, which the workflow does not have. Link it to a node that is there.`,
  MissingOutput: ({ outputs, slot, source, sourceClass, ...at }) =>
    `${place(at)} is linked to output ${slot} of node ${source} (${sourceClass}), which ${
      outputs === 0 ? "has no outputs" : outputs === 1 ? "has only output 0" : `has outputs 0 to ${outputs - 1}`
    }. Link it to an output that is there.`,
  TypeMismatch: ({ expected, received, slot, source, sourceClass, ...at }) =>
    `${place(at)} takes ${expected}, but is linked to output ${slot} of node ${source} (${sourceClass}), which gives ${received}. Link it to an output of a type it takes.`,
  MissingInput: ({ input, ...at }) =>
    `${node(at)} requires ${input}, which it neither links nor gives a value. Link it to another node's output or give it a value. If only the editor fills it, as with a 3D viewer's state, export the workflow from there with File > Export (API).`,
  UnknownInput: ({ closest, input, ...at }) =>
    `${node(at)} sets "${input}", which it does not take. ${suggest(closest, "Remove it, or update the node to the version that has it.")}`,
  // Only a DynamicCombo has a link refused for its kind. What looks like one on another input is a list value.
  WrongKind: ({ type, value, ...at }) =>
    `${place(at)} is ${
      type === DYNAMIC_COMBO && ApiGraph.isLink(value) ? `a link to node ${value[0]}` : shown(value)
    }, but takes ${Option.getOrElse(Record.get(kinds, type), () => type)} (${type}). Give it ${
      Predicate.isString(value) && (type === "INT" || type === "FLOAT") ? "one in decimal digits, not as text" : "that"
    }.`,
  NotInteger: ({ value, ...at }) =>
    `${place(at)} is ${value}, but takes a whole number: ComfyUI would cut it to ${Math.trunc(value)}. Give it a whole number.`,
  BelowMin: ({ min, value, ...at }) => `${place(at)} is ${value}, below its minimum of ${min}. Give it ${min} or more.`,
  AboveMax: ({ max, value, ...at }) => `${place(at)} is ${value}, above its maximum of ${max}. Give it ${max} or less.`,
  UnknownChoice: ({ choices, value, ...at }) =>
    `${place(at)} is ${shown(value)}, which is not one of its choices. ${offer(choices)}`,
  UnknownOption: ({ choices, value, ...at }) =>
    `${place(at)} is ${shown(value)}, which is not one of its options. ${offer(choices)}`,
  TooFewCopies: ({ min, missing, ...at }) =>
    `${place(at)} takes at least ${min} inputs, and ${listed(missing, "and")} ${
      missing.length === 1 ? "is" : "are"
    } missing. Link or set ${missing.length === 1 ? "it" : "them"}.`,
  TooFewRows: ({ min, rows, ...at }) =>
    `${place(at)} has ${rows} ${rows === 1 ? "row" : "rows"}, but takes at least ${min}. Add ${
      min - rows === 1 ? "a row" : "rows"
    }.`,
  TooManyRows: ({ max, row, ...at }) =>
    `${place(at)} has a row numbered ${row}, but takes at most ${max} rows, numbered 0 to ${
      max - 1
    }. Remove the rows past ${max - 1}.`,
  UnknownRowInput: ({ fields, group, input, ...at }) =>
    `${node(at)} sets ${input}, which names no field of a row of ${group}: a row's fields are ${group}.<row>.<field>, with <row> a number from 0 written without leading zeros and <field> ${
      fields.length === 1 ? listed(fields, "or") : `one of ${listed(fields, "or")}`
    }.`,
  MissingModel: ({ choices, file, folder, ...at }) =>
    `${place(at)} is ${shown(file)}, a model file the server does not have${
      folder === undefined ? "" : ` in its ${folder} folder`
    }. ${Choices.guards.Closest(choices) ? offer(choices) : `Put the file in the server's ${folder ?? "model"} folder, or use one it has.`}`,
  MissingInputFile: ({ choices, file, ...at }) =>
    `${place(at)} is ${shown(file)}, which is not in the server's input folder. ${
      Choices.guards.Closest(choices) ? `${offer(choices)} ` : ""
    }Upload the file (UploadImage) before queueing the workflow.`,
  BadSettings: ({ message }) =>
    `The workflow's effect-comfy settings cannot be read: ${message}. Fix them, or remove them to use the defaults.`,
  UnknownName: ({ closest, name }) =>
    `"${name}" names no input of this workflow. ${suggest(closest, "List the parameters to see the names it takes.")}`,
  AmbiguousName: ({ candidates, name }) =>
    `"${name}" could mean ${Array.join(candidates, " or ")}. Use one of those instead.`,
  UnknownOutput: ({ closest, name }) =>
    `"${name}" names no output node of this workflow. ${suggest(closest, "Use the title or id of one of its output nodes.")}`,
  NotSettable: ({ reason, ...at }) => `${place(at)} cannot be set: ${reason}. Set an input that takes a value instead.`,
  BadValue: ({ message, ...at }) => `${place(at)}: ${message}. Give it a value the input takes.`,
  Conflict: ({ names, ...at }) =>
    `${place(at)} is set more than once, by ${Array.join(names, " and ")}. Keep one of them.`,
  MissingValue: (at) =>
    `${place(at)} is required and has no value. Give it one by its address, ${at.nodeId}.${at.input}, or by a name.`,
  NotUploadable: (at) =>
    `${place(at)} does not take an uploaded file. Upload to an image input, or give this one a value.`,
  Malformed: ({ message }) => message,
  GroupNodes: () =>
    "This workflow uses legacy group nodes. Open it in ComfyUI and save it again to turn them into subgraphs.",
  WidgetsMismatch: ({ actual, expected, ...at }) =>
    `${node(at)} saved ${actual} widget values where its class has ${expected}. Open it in ComfyUI and save it again.`,
  QueueTimeValue: ({ reason, ...at }) => `${place(at)}: ${reason}.`,
  Unresolved: ({ reason, ...at }) => `${place(at)}: ${reason}. Reconnect it in ComfyUI and save the workflow again.`,
  EditorOnlyClass: ({ classType, nodeId }) =>
    `Node ${nodeId} is a ${classType}, the name of an editor-only class that replaces the server's in the editor and is never queued, so the editor cannot hold it.`,
  Unplaceable: ({ reason, ...at }) => `${place(at)}: ${reason}.`
})
