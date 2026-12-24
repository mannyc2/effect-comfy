/**
 * Checking an API-format workflow before it is queued, as ComfyUI checks a
 * prompt in `execution.py` (`validate_prompt` and `validate_inputs`, v0.46.4).
 *
 * Two checks use it: `Graph.validate`, offline, over the `Graph` nodes a
 * caller has, and `ComfyPreflight`, over the server's `object_info`. Each
 * describes its node classes as `Class`es, whose inputs are `Field`s, and
 * this module does the checking, so the two cannot drift: what one finds
 * wrong with a value, a link or a dynamic input, the other finds wrong too,
 * given the same description.
 *
 * Where it differs from ComfyUI (`docs/workflows.md` lists each case):
 *
 * - It checks every node. ComfyUI checks only the nodes its output nodes read
 *   from, and queues a workflow when one output node passes.
 * - It takes a value of an input's own kind only: ComfyUI converts with
 *   Python's `int`, `float`, `str` and `bool`, so it cuts `2.5` to `2` for an
 *   `INT` and takes any value for a `STRING` or a `BOOLEAN`.
 * - It checks a DynamicCombo's option, and asks for one when the input is
 *   required: ComfyUI expands only an option it finds, and says nothing when
 *   it finds none.
 * - It does not check a value given to an input that takes links (ComfyUI
 *   does not), nor any name a class does not declare (ComfyUI ignores them).
 */
import { Array, Data, Formatter, Match, Option, Order, Predicate, Record, Result, Schema, String } from "effect"
import type { ApiNode } from "../workflow/ApiWorkflow.ts"
import * as NodeSpec from "../workflow/NodeSpec.ts"
import { Choices } from "../workflow/Template.ts"
import * as ApiGraph from "./apiGraph.ts"
import * as Closest from "./closest.ts"

// -----------------------------------------------------------------------------
// What a class takes
// -----------------------------------------------------------------------------

/**
 * What a list of choices names: model files, files of the input folder that
 * the editor can upload (`LoadImage`'s images), or neither.
 */
export type Files = "model" | "upload" | undefined

/**
 * What one input takes. `links` is the types a link to a value input may
 * give, as ComfyUI writes a type (`INT`, `FLOAT,INT`, `*` for any).
 *
 * - `Link`: a link of `types`. A value is taken unchecked, as ComfyUI takes
 *   one: the editor sends values for widgets it draws itself (a color, a
 *   curve), which a server describes as links.
 * - `Int`, `Float`, `String`, `Boolean`: a value of that kind, or a link.
 * - `Combo`: one of `options`, or a list of them when `multiselect`, or a
 *   link. `options` is `None` when they are not known (a `Graph.file()`
 *   input, whose files change with the server), and `multiselect` is
 *   `undefined` when that is not known, so a list of choices is taken.
 * - `Autogrow`: copies of `template` named `names` under it; the first `min`
 *   are required when `required` is.
 * - `DynamicCombo`: the key of one of its options, whose inputs follow under
 *   its name.
 * - `DynamicGroup`: rows of `fields`, `min` to `max` of them, under its name
 *   and the row's number.
 * - `Dynamic`: names under it, unchecked.
 */
export type Field = Data.TaggedEnum<{
  Link: { readonly types: string }
  Int: { readonly min: number | undefined; readonly max: number | undefined; readonly links: string }
  Float: { readonly min: number | undefined; readonly max: number | undefined; readonly links: string }
  String: { readonly links: string }
  Boolean: { readonly links: string }
  Combo: {
    readonly options: Option.Option<ReadonlyArray<NodeSpec.Choice>>
    readonly multiselect: boolean | undefined
    readonly files: Files
    readonly links: string
  }
  Autogrow: {
    readonly template: Field
    readonly required: boolean
    readonly names: ReadonlyArray<string>
    readonly min: number
  }
  DynamicCombo: { readonly options: ReadonlyArray<{ readonly key: string; readonly inputs: ReadonlyArray<Named> }> }
  DynamicGroup: { readonly fields: ReadonlyArray<Named>; readonly min: number; readonly max: number }
  Dynamic: {}
}>

export const Field = Data.taggedEnum<Field>()

/** One input of a class, or of an option or a row, by its own name. */
export interface Named {
  readonly name: string
  readonly required: boolean
  readonly field: Field
}

/**
 * A node class: its inputs, the type of each output by slot, and whether it
 * is an output node, when that is known (a `Graph.Node` does not say).
 */
export interface Class {
  readonly classType: string
  readonly inputs: ReadonlyArray<Named>
  readonly outputs: ReadonlyArray<string>
  readonly outputNode: boolean | undefined
}

/** A class a caller may have meant, by the names it goes by. */
export interface Known {
  readonly classType: string
  readonly title: string
}

// -----------------------------------------------------------------------------
// What the server's definitions say
// -----------------------------------------------------------------------------

// The types a link to a value input may give: those it was declared with when
// it is shown as the widget of another (`FLOAT,INT` shown as `FLOAT`).
const linksOf = (slot: NodeSpec.InputSlot, own: string): string => slot.socketType ?? own

// A file name ends in an extension of two or more characters that starts
// with a letter (`.pt`, `.safetensors`, `.png`), in a folder or not; sampler
// names and versions (`v1.5`, `2.0`) do not. `NodeCodegen` tells the server's
// files from fixed choices the same way, and writes such a list as
// `Graph.file()`.
export const looksLikeFile = (choice: NodeSpec.Choice): boolean =>
  Predicate.isString(choice) && /\.[A-Za-z][A-Za-z0-9]{1,11}$/.test(choice)

const filesOf = (combo: Extract<NodeSpec.InputSpec, { readonly _tag: "Combo" }>): Files =>
  combo.upload !== undefined
    ? "upload"
    : combo.files === true ||
        !Array.isReadonlyArrayNonEmpty(combo.options) ||
        Array.some(combo.options, (choice) => looksLikeFile(choice))
      ? "model"
      : undefined

// The inputs of an option or a row: the required ones, then the optional
// ones, each once (the required one, as ComfyUI reads it).
const namedFields = (fields: {
  readonly required: Readonly<Record<string, unknown>>
  readonly optional: Readonly<Record<string, unknown>>
}): ReadonlyArray<Named> =>
  Array.dedupeWith(
    [
      ...Array.map(Record.toEntries(fields.required), ([name, raw]) => namedOf(NodeSpec.inputSlot(name, raw, true))),
      ...Array.map(Record.toEntries(fields.optional), ([name, raw]) => namedOf(NodeSpec.inputSlot(name, raw, false)))
    ],
    (a, b) => a.name === b.name
  )

const fieldOf = (slot: NodeSpec.InputSlot): Field =>
  NodeSpec.InputSpec.match(slot.spec, {
    Link: ({ types }) => Field.Link({ types: Array.join(types, ",") }),
    Int: ({ max, min }) => Field.Int({ min, max, links: linksOf(slot, "INT") }),
    Float: ({ max, min }) => Field.Float({ min, max, links: linksOf(slot, "FLOAT") }),
    String: () => Field.String({ links: linksOf(slot, "STRING") }),
    Boolean: () => Field.Boolean({ links: linksOf(slot, "BOOLEAN") }),
    Combo: (combo) =>
      Field.Combo({
        options: Option.some(combo.options),
        multiselect: combo.multiselect === true,
        files: filesOf(combo),
        links: linksOf(slot, "COMBO")
      }),
    DynamicCombo: ({ options }) =>
      Field.DynamicCombo({
        options: Array.map(options, (option) => ({ key: option.key, inputs: namedFields(option) }))
      }),
    DynamicGroup: (group) => Field.DynamicGroup({ fields: namedFields(group), min: group.min, max: group.max }),
    Autogrow: ({ min, names, required, template }) =>
      Field.Autogrow({
        template: fieldOf(NodeSpec.inputSlot("template", template, required)),
        required,
        names: NodeSpec.autogrowNames(names),
        min
      }),
    Dynamic: () => Field.Dynamic(),
    // A spec `NodeSpec` cannot read takes anything, as a link of any type does.
    Opaque: () => Field.Link({ types: "*" })
  })

const namedOf = (slot: NodeSpec.InputSlot): Named => ({
  name: slot.name,
  required: slot.required,
  field: fieldOf(slot)
})

/** A class as the server's definition describes it. */
export const fromSpec = (spec: NodeSpec.NodeSpec): Class => ({
  classType: spec.classType,
  inputs: Array.map(
    Array.dedupeWith(spec.inputs, (a, b) => a.name === b.name),
    (slot) => namedOf(slot)
  ),
  outputs: Array.map(spec.outputs, (output) => output.type),
  outputNode: spec.outputNode
})

// -----------------------------------------------------------------------------
// Problems
// -----------------------------------------------------------------------------

const Where = { nodeId: Schema.String, classType: Schema.String, input: Schema.String }

/** The problems both checks find. */
export const offlineCases = {
  UnknownNodeClass: { nodeId: Schema.String, classType: Schema.String, closest: Schema.Array(Schema.String) },
  MissingInput: Where,
  WrongKind: { ...Where, type: Schema.String, value: Schema.Unknown },
  NotInteger: { ...Where, value: Schema.Finite },
  BelowMin: { ...Where, value: Schema.Finite, min: Schema.Finite },
  AboveMax: { ...Where, value: Schema.Finite, max: Schema.Finite },
  UnknownChoice: { ...Where, value: NodeSpec.Choice, choices: Choices },
  UnknownOption: { ...Where, value: Schema.String, choices: Choices },
  MalformedLink: Where,
  MissingSource: { ...Where, source: Schema.String },
  MissingOutput: {
    ...Where,
    source: Schema.String,
    sourceClass: Schema.String,
    slot: Schema.Int,
    outputs: Schema.Int
  },
  TypeMismatch: {
    ...Where,
    source: Schema.String,
    sourceClass: Schema.String,
    slot: Schema.Int,
    received: Schema.String,
    expected: Schema.String
  },
  Loop: { nodes: Schema.NonEmptyArray(Schema.String) },
  TooFewCopies: { ...Where, min: Schema.Int, missing: Schema.NonEmptyArray(Schema.String) },
  TooFewRows: { ...Where, rows: Schema.Int, min: Schema.Int },
  TooManyRows: { ...Where, row: Schema.Int, max: Schema.Int },
  UnknownRowInput: { ...Where, group: Schema.String, fields: Schema.Array(Schema.String) }
} as const

/** The problems only a server's definitions show. */
export const liveCases = {
  MalformedNode: { nodeId: Schema.String, message: Schema.String },
  NoOutputNode: {},
  MissingModel: { ...Where, file: Schema.String, choices: Choices, folder: Schema.optional(Schema.String) },
  MissingInputFile: { ...Where, file: Schema.String, choices: Choices }
} as const

export const OfflineProblem = Schema.TaggedUnion(offlineCases)

export type OfflineProblem = typeof OfflineProblem.Type

export const Problem = Schema.TaggedUnion({ ...offlineCases, ...liveCases })

export type Problem = typeof Problem.Type

// At most this many choices are listed when none is near the value given.
const MAX_LISTED_CHOICES = 10

/** The choices to offer for `value`: the nearest, or else all of them or how many. */
export const choicesFor = (value: NodeSpec.Choice, options: ReadonlyArray<NodeSpec.Choice>): Choices =>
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

// -----------------------------------------------------------------------------
// Describing a problem
// -----------------------------------------------------------------------------

// Text longer than this is cut where a problem's text repeats it.
const MAX_QUOTED = 200

// A value as a workflow would hold it, cut when it is long.
const shown = (value: unknown): string => {
  const text = Formatter.format(value, { ignoreToString: true })
  return text.length > MAX_QUOTED ? `${String.slice(text, 0, MAX_QUOTED)}... (${text.length} characters)` : text
}

const listed = (items: ReadonlyArray<string>, last: string): string =>
  Array.match(items, {
    onEmpty: () => "",
    onNonEmpty: (all) =>
      all.length === 1
        ? Array.headNonEmpty(all)
        : `${Array.join(Array.initNonEmpty(all), ", ")} ${last} ${Array.lastNonEmpty(all)}`
  })

const offer: (choices: Choices) => string = Choices.match({
  Closest: ({ choices }) =>
    `Did you mean ${listed(
      Array.map(choices, (choice) => shown(choice)),
      "or"
    )}?`,
  All: ({ choices }) =>
    Array.match(choices, {
      onEmpty: () => "It has no choices.",
      onNonEmpty: (all) =>
        all.length === 1
          ? `Its only choice is ${shown(Array.headNonEmpty(all))}.`
          : `Use one of ${listed(
              Array.map(all, (choice) => shown(choice)),
              "or"
            )}.`
    }),
  Many: ({ count }) => `None of its ${count} choices is near it.`
})

const kinds: Readonly<Record<string, string>> = {
  INT: "a whole number",
  FLOAT: "a number",
  STRING: "text",
  BOOLEAN: "true or false",
  COMBO: "one of its choices",
  COMFY_DYNAMICCOMBO_V3: "the key of one of its options"
}

const kindOf = (type: string): string => Option.getOrElse(Record.get(kinds, type), () => type)

const of = (node: string, classType: string): string => `Node ${node} (${classType})`

/**
 * What is wrong, and what to do about it. A class that is not known is
 * described by where it was looked for: what has none of it (`lacks`), and
 * what to do when no class near it is (`otherwise`).
 */
export const describe =
  (unknown: { readonly lacks: string; readonly otherwise: (node: string) => string }) =>
  (problem: Problem): string =>
    Problem.match(problem, {
      UnknownNodeClass: ({ classType, closest, nodeId }) =>
        `Node ${nodeId} is a ${classType}, ${unknown.lacks}. ${Array.match(closest, {
          onEmpty: () => unknown.otherwise(nodeId),
          onNonEmpty: (nearest) =>
            `Did you mean ${listed(
              Array.map(nearest, (each) => shown(each)),
              "or"
            )}?`
        })}`,
      MissingInput: ({ classType, input, nodeId }) =>
        `${of(nodeId, classType)} requires ${input}, which it neither links nor gives a value. Link it to another node's output or give it a value.`,
      WrongKind: ({ classType, input, nodeId, type, value }) =>
        `${of(nodeId, classType)}'s ${input} is ${ApiGraph.isLink(value) ? `a link to node ${value[0]}` : shown(value)}, but takes ${kindOf(type)} (${type}). Give it that.`,
      NotInteger: ({ classType, input, nodeId, value }) =>
        `${of(nodeId, classType)}'s ${input} is ${value}, but takes a whole number: ComfyUI would cut it to ${Math.trunc(value)}. Give it a whole number.`,
      BelowMin: ({ classType, input, min, nodeId, value }) =>
        `${of(nodeId, classType)}'s ${input} is ${value}, below its minimum of ${min}. Give it ${min} or more.`,
      AboveMax: ({ classType, input, max, nodeId, value }) =>
        `${of(nodeId, classType)}'s ${input} is ${value}, above its maximum of ${max}. Give it ${max} or less.`,
      UnknownChoice: ({ choices, classType, input, nodeId, value }) =>
        `${of(nodeId, classType)}'s ${input} is ${shown(value)}, which is not one of its choices. ${offer(choices)}`,
      UnknownOption: ({ choices, classType, input, nodeId, value }) =>
        `${of(nodeId, classType)}'s ${input} is ${shown(value)}, which is not one of its options. ${offer(choices)}`,
      MalformedLink: ({ classType, input, nodeId }) =>
        `${of(nodeId, classType)}'s ${input} holds a list that is not a link, and ComfyUI reads every list as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0]; a list value is sent as { "__value__": [...] }.`,
      MissingSource: ({ classType, input, nodeId, source }) =>
        `${of(nodeId, classType)}'s ${input} is linked to node ${source}, which the workflow does not have. Link it to a node that is there.`,
      MissingOutput: ({ classType, input, nodeId, outputs, slot, source, sourceClass }) =>
        `${of(nodeId, classType)}'s ${input} is linked to output ${slot} of node ${source} (${sourceClass}), which ${
          outputs === 0 ? "has no outputs" : outputs === 1 ? "has only output 0" : `has outputs 0 to ${outputs - 1}`
        }. Link it to an output that is there.`,
      TypeMismatch: ({ classType, expected, input, nodeId, received, slot, source, sourceClass }) =>
        `${of(nodeId, classType)}'s ${input} takes ${expected}, but is linked to output ${slot} of node ${source} (${sourceClass}), which gives ${received}. Link it to an output of a type it takes.`,
      Loop: ({ nodes }) =>
        `${nodes.length === 1 ? `Node ${nodes[0]} feeds itself` : `Nodes ${Array.join(nodes, ", ")} feed each other`} in a loop, which ComfyUI cannot run. Remove one of the links.`,
      TooFewCopies: ({ classType, input, min, missing, nodeId }) =>
        `${of(nodeId, classType)}'s ${input} takes at least ${min} inputs, and ${listed(missing, "and")} ${
          missing.length === 1 ? "is" : "are"
        } missing. Link or set ${missing.length === 1 ? "it" : "them"}.`,
      TooFewRows: ({ classType, input, min, nodeId, rows }) =>
        `${of(nodeId, classType)}'s ${input} has ${rows} ${rows === 1 ? "row" : "rows"}, but takes at least ${min}. Add ${
          min - rows === 1 ? "a row" : "rows"
        }.`,
      TooManyRows: ({ classType, input, max, nodeId, row }) =>
        `${of(nodeId, classType)}'s ${input} has a row numbered ${row}, but takes at most ${max} rows, numbered 0 to ${
          max - 1
        }. Remove the rows past ${max - 1}.`,
      UnknownRowInput: ({ classType, fields, group, input, nodeId }) =>
        `${of(nodeId, classType)} sets ${input}, which names no field of a row of ${group}: a row's fields are ${group}.<row>.<field>, with <row> a number from 0 written without leading zeros and <field> ${
          fields.length === 1 ? listed(fields, "or") : `one of ${listed(fields, "or")}`
        }.`,
      MalformedNode: ({ message, nodeId }) =>
        `Node ${nodeId} is not a ComfyUI node: ${message}. Export the workflow from ComfyUI again.`,
      NoOutputNode: () =>
        "The workflow has no output node, one that saves or shows a result (such as SaveImage or PreviewImage), so ComfyUI would run nothing and refuses it. Add one, linked to the result to keep.",
      MissingModel: ({ choices, classType, file, folder, input, nodeId }) =>
        `${of(nodeId, classType)}'s ${input} is ${shown(file)}, a model file the server does not have${
          folder === undefined ? "" : ` in its ${folder} folder`
        }. ${Choices.guards.Closest(choices) ? offer(choices) : `Put the file in the server's ${folder ?? "model"} folder, or use one it has.`}`,
      MissingInputFile: ({ choices, classType, file, input, nodeId }) =>
        `${of(nodeId, classType)}'s ${input} is ${shown(file)}, which is not in the server's input folder. ${
          Choices.guards.Closest(choices) ? `${offer(choices)} ` : ""
        }Upload the file (UploadImage) before queueing the workflow.`
    })

// -----------------------------------------------------------------------------
// Checking
// -----------------------------------------------------------------------------

/** A value given to an input of fixed or listed choices that is not one of them. */
export interface Miss {
  readonly nodeId: string
  readonly classType: string
  readonly input: string
  readonly value: NodeSpec.Choice
  readonly options: ReadonlyArray<NodeSpec.Choice>
  readonly files: Files
}

/** A value not among an input's choices, as a problem that names its nearest choices. */
export const notInList = (miss: Miss): OfflineProblem =>
  OfflineProblem.cases.UnknownChoice.make({
    nodeId: miss.nodeId,
    classType: miss.classType,
    input: miss.input,
    value: miss.value,
    choices: choicesFor(miss.value, miss.options)
  })

interface Context<P> {
  readonly workflow: Readonly<Record<string, ApiNode>>
  readonly classOf: (classType: string) => Option.Option<Class>
  readonly missed: (miss: Miss) => P
}

interface At {
  readonly nodeId: string
  readonly classType: string
}

// Whether a link of `received` fits an input of `expected`, as ComfyUI's
// `validate_node_input` decides (`comfy_execution/validation.py`, not strict):
// the same type, either one `*` or a MatchType, or, read as comma-separated
// lists of types, either one holding `*` or the two sharing a type.
const typesIn = (type: string): ReadonlyArray<string> => Array.map(String.split(type, ","), (part) => String.trim(part))

const matchType = "COMFY_MATCHTYPE_V3"

export const typesMatch = (received: string, expected: string): boolean => {
  if (received === expected) {
    return true
  }
  if (received === "*" || expected === "*" || received === matchType || expected === matchType) {
    return true
  }
  const given = typesIn(received)
  const taken = typesIn(expected)
  return (
    Array.contains(given, "*") || Array.contains(taken, "*") || Array.some(given, (type) => Array.contains(taken, type))
  )
}

const checkLink = <P>(
  context: Context<P>,
  at: At,
  input: string,
  value: ReadonlyArray<unknown>,
  expected: string
): ReadonlyArray<OfflineProblem | P> => {
  const where = { ...at, input }
  if (!ApiGraph.isLink(value)) {
    return [OfflineProblem.cases.MalformedLink.make(where)]
  }
  const [source, slot] = value
  return Option.match(Record.get(context.workflow, source), {
    onNone: () => [OfflineProblem.cases.MissingSource.make({ ...where, source })],
    onSome: (sourceNode) =>
      Option.match(context.classOf(sourceNode.class_type), {
        // The source's own problem says its class is unknown.
        onNone: () => [],
        onSome: (sourceClass) =>
          Option.match(Array.get(sourceClass.outputs, slot), {
            onNone: () => [
              OfflineProblem.cases.MissingOutput.make({
                ...where,
                source,
                sourceClass: sourceClass.classType,
                slot,
                outputs: sourceClass.outputs.length
              })
            ],
            onSome: (received) =>
              typesMatch(received, expected)
                ? []
                : [
                    OfflineProblem.cases.TypeMismatch.make({
                      ...where,
                      source,
                      sourceClass: sourceClass.classType,
                      slot,
                      received,
                      expected
                    })
                  ]
          })
      })
  })
}

// A list value, which a workflow holds as `{ "__value__": [...] }`: ComfyUI
// unwraps one before it checks the value of any input.
const decodeWrapped = Schema.decodeUnknownOption(Schema.Struct({ __value__: Schema.Unknown }))

const unwrapped = (value: unknown): unknown =>
  Option.match(decodeWrapped(value), {
    onNone: () => value,
    onSome: ({ __value__: inner }) => inner
  })

const isChoice = Schema.is(NodeSpec.Choice)

// An annotation ComfyUI reads at the end of an input file's name, naming the
// folder it is in (`folder_paths.annotated_filepath`).
const annotations = [" [input]", " [output]", " [temp]"]

// Whether ComfyUI may take an uploaded file that is not among the input's
// choices: the list holds the files at the top of the input folder, and a
// node that loads one (`LoadImage`) checks that the file exists instead, so a
// file in a folder under it, or annotated as being in the output or temp
// folder, may be there.
const mayExist = (value: NodeSpec.Choice, options: ReadonlyArray<NodeSpec.Choice>): boolean =>
  Predicate.isString(value) &&
  (String.includes(value, "/") ||
    String.includes(value, "\\") ||
    (String.endsWith(value, " [input]")
      ? Array.contains(options, String.slice(value, 0, -" [input]".length))
      : Array.some(annotations, (annotation) => String.endsWith(value, annotation))))

const checkChoice = <P>(
  context: Context<P>,
  at: At,
  input: string,
  value: NodeSpec.Choice,
  combo: Extract<Field, { readonly _tag: "Combo" }>
): ReadonlyArray<OfflineProblem | P> =>
  Option.match(combo.options, {
    onNone: () => [],
    onSome: (options) =>
      Array.contains(options, value) || (combo.files === "upload" && mayExist(value, options))
        ? []
        : [context.missed({ ...at, input, value, options, files: combo.files })]
  })

const wrongKind = (at: At, input: string, type: string, value: unknown): OfflineProblem =>
  OfflineProblem.cases.WrongKind.make({ ...at, input, type, value })

const isInt = Field.$is("Int")

// A number for an `Int` or a `Float`, within its bounds.
const checkNumber = (
  at: At,
  input: string,
  value: unknown,
  number: Extract<Field, { readonly _tag: "Int" | "Float" }>
): ReadonlyArray<OfflineProblem> => {
  const where = { ...at, input }
  if (!Predicate.isNumber(value) || !Number.isFinite(value)) {
    return [wrongKind(at, input, isInt(number) ? "INT" : "FLOAT", value)]
  }
  if (isInt(number) && !Number.isInteger(value)) {
    return [OfflineProblem.cases.NotInteger.make({ ...where, value })]
  }
  if (number.min !== undefined && value < number.min) {
    return [OfflineProblem.cases.BelowMin.make({ ...where, value, min: number.min })]
  }
  if (number.max !== undefined && value > number.max) {
    return [OfflineProblem.cases.AboveMax.make({ ...where, value, max: number.max })]
  }
  return []
}

// The field of an input that is no dynamic one.
type PlainField = Extract<Field, { readonly _tag: "Link" | "Int" | "Float" | "String" | "Boolean" | "Combo" }>

// A value given to an input that is no dynamic one, which is not a link.
const checkValue = <P>(
  context: Context<P>,
  at: At,
  input: string,
  value: unknown,
  field: PlainField
): ReadonlyArray<OfflineProblem | P> =>
  Match.value(field).pipe(
    Match.withReturnType<ReadonlyArray<OfflineProblem | P>>(),
    Match.tagsExhaustive({
      Link: () => [],
      Int: (int) => checkNumber(at, input, value, int),
      Float: (float) => checkNumber(at, input, value, float),
      String: () => (Predicate.isString(value) ? [] : [wrongKind(at, input, "STRING", value)]),
      Boolean: () => (Predicate.isBoolean(value) ? [] : [wrongKind(at, input, "BOOLEAN", value)]),
      Combo: (combo) => {
        if (Array.isArray(value) && combo.multiselect !== false) {
          return Array.flatMap(value, (choice) =>
            isChoice(choice) ? checkChoice(context, at, input, choice, combo) : [wrongKind(at, input, "COMBO", choice)]
          )
        }
        return isChoice(value) ? checkChoice(context, at, input, value, combo) : [wrongKind(at, input, "COMBO", value)]
      }
    })
  )

// Whether `values` give an input anything. A value of `undefined` is not sent:
// JSON has none.
const isGiven = (values: Readonly<Record<string, unknown>>, input: string): boolean =>
  Option.exists(Record.get(values, input), (value) => value !== undefined)

// One input that is no dynamic one, under its full name.
const checkPlain = <P>(
  context: Context<P>,
  at: At,
  { field, name: input, required }: Named & { readonly field: PlainField },
  values: Readonly<Record<string, unknown>>
): ReadonlyArray<OfflineProblem | P> => {
  const value = Option.getOrUndefined(Record.get(values, input))
  if (value === undefined) {
    return required ? [OfflineProblem.cases.MissingInput.make({ ...at, input })] : []
  }
  return Array.isArray(value)
    ? checkLink(context, at, input, value, Field.$is("Link")(field) ? field.types : field.links)
    : checkValue(context, at, input, unwrapped(value), field)
}

// A row number as ComfyUI reads one: ASCII digits, without a leading zero.
const decodeRow = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^(?:0|[1-9]\d*)$/u)).pipe(
    Schema.decodeTo(Schema.FiniteFromString.check(Schema.isInt()))
  )
)

// The rows of a group named `name`, read from the names under it: the
// number of each row given, and the names under it that are not
// `<row>.<field>`.
const rowsOf = (
  name: string,
  fields: ReadonlyArray<string>,
  values: Readonly<Record<string, unknown>>
): { readonly rows: ReadonlyArray<number>; readonly unknown: ReadonlyArray<string> } => {
  const [rows, unknown] = Array.partition(
    Array.filter(Record.keys(values), (key) => String.startsWith(key, `${name}.`) && isGiven(values, key)),
    (key): Result.Result<number, string> => {
      const rest = String.slice(key, name.length + 1)
      return Result.fromOption(
        Option.flatMap(String.indexOf(rest, "."), (dot) =>
          Array.contains(fields, String.slice(rest, dot + 1)) ? decodeRow(String.slice(rest, 0, dot)) : Option.none()
        ),
        () => key
      )
    }
  )
  return { rows: Array.sort(Array.dedupe(rows), Order.Number), unknown }
}

// Every input of `inputs`, named under `prefix`, as a node's `values` give
// them: a dynamic input expanded as ComfyUI expands it
// (`comfy_api/latest/_io.py`), then each input it expands into checked.
const checkInputs = <P>(
  context: Context<P>,
  at: At,
  prefix: string,
  inputs: ReadonlyArray<Named>,
  values: Readonly<Record<string, unknown>>
): ReadonlyArray<OfflineProblem | P> =>
  Array.flatMap(inputs, ({ field, name: own, required }): ReadonlyArray<OfflineProblem | P> => {
    const name = `${prefix}${own}`
    const plain = (plainField: PlainField) => checkPlain(context, at, { name, required, field: plainField }, values)
    return Field.$match(field, {
      Link: (link) => plain(link),
      Int: (int) => plain(int),
      Float: (float) => plain(float),
      String: (text) => plain(text),
      Boolean: (flag) => plain(flag),
      Combo: (combo) => plain(combo),
      // The first `min` copies are required when the template is; the rest
      // can be left out.
      Autogrow: (autogrow) => {
        const copies: ReadonlyArray<Named> = Array.map(autogrow.names, (copy, index) => ({
          name: copy,
          required: autogrow.required && index < autogrow.min,
          field: autogrow.template
        }))
        const missing = Array.filterMap(copies, (copy) =>
          copy.required && !isGiven(values, `${name}.${copy.name}`)
            ? Result.succeed(`${name}.${copy.name}`)
            : Result.failVoid
        )
        return [
          ...(Array.isReadonlyArrayNonEmpty(missing)
            ? [OfflineProblem.cases.TooFewCopies.make({ ...at, input: name, min: autogrow.min, missing })]
            : []),
          ...checkInputs(
            context,
            at,
            `${name}.`,
            Array.map(copies, (copy) => ({ ...copy, required: false })),
            values
          )
        ]
      },
      // ComfyUI compares the key it holds with each option's own: anything
      // but a string, a link included, matches none.
      DynamicCombo: ({ options }) => {
        const value = Option.getOrUndefined(Record.get(values, name))
        if (value === undefined) {
          return required ? [OfflineProblem.cases.MissingInput.make({ ...at, input: name })] : []
        }
        if (!Predicate.isString(value)) {
          return [wrongKind(at, name, "COMFY_DYNAMICCOMBO_V3", value)]
        }
        return Option.match(
          Array.findFirst(options, (option) => option.key === value),
          {
            onNone: () => [
              OfflineProblem.cases.UnknownOption.make({
                ...at,
                input: name,
                value,
                choices: choicesFor(
                  value,
                  Array.map(options, (option) => option.key)
                )
              })
            ],
            onSome: (option) => checkInputs(context, at, `${name}.`, option.inputs, values)
          }
        )
      },
      // A row is there when any of its fields is given; a row's required
      // fields are then required.
      DynamicGroup: (group) => {
        const fields = Array.map(group.fields, (each) => each.name)
        const { rows, unknown } = rowsOf(name, fields, values)
        const past = Array.filter(rows, (row) => row >= group.max)
        const highest = Array.reduce(past, -1, (top, row) => Math.max(top, row))
        return [
          ...Array.map(unknown, (input) =>
            OfflineProblem.cases.UnknownRowInput.make({ ...at, input, group: name, fields })
          ),
          ...(highest >= 0
            ? [OfflineProblem.cases.TooManyRows.make({ ...at, input: name, row: highest, max: group.max })]
            : []),
          ...(rows.length < group.min
            ? [OfflineProblem.cases.TooFewRows.make({ ...at, input: name, rows: rows.length, min: group.min })]
            : []),
          ...Array.flatMap(
            Array.filter(rows, (row) => row < group.max),
            (row: number) => checkInputs(context, at, `${name}.${row}.`, group.fields, values)
          )
        ]
      },
      Dynamic: () => []
    })
  })

/**
 * Every problem with `workflow`, node by node in its order, then its loops.
 * `classOf` describes a node's class, or gives `None` for a class there is
 * none of, which is suggested from `known`; `missed` names a value that is
 * not among its input's choices.
 */
export const check = <P>(
  workflow: Readonly<Record<string, ApiNode>>,
  classOf: (classType: string) => Option.Option<Class>,
  known: ReadonlyArray<Known>,
  missed: (miss: Miss) => P
): ReadonlyArray<OfflineProblem | P> => {
  const context: Context<P> = { workflow, classOf, missed }
  // Each unknown class once: comparing it with every known class is slow, and
  // a workflow may hold many nodes of it.
  const suggested = new Map(
    Array.map(
      Array.filter(Array.dedupe(Array.map(Record.values(workflow), (node) => node.class_type)), (classType) =>
        Option.isNone(classOf(classType))
      ),
      (classType) =>
        [
          classType,
          Array.dedupe(
            Array.map(
              Closest.closest(classType, known, (each) => [each.classType, each.title]),
              (each) => each.classType
            )
          )
        ] as const
    )
  )
  return [
    ...Array.flatMap(Record.toEntries(workflow), ([nodeId, { class_type: classType, inputs }]) =>
      Option.match(classOf(classType), {
        onNone: (): ReadonlyArray<OfflineProblem | P> => [
          OfflineProblem.cases.UnknownNodeClass.make({
            nodeId,
            classType,
            closest: suggested.get(classType) ?? []
          })
        ],
        onSome: (spec) => checkInputs(context, { nodeId, classType }, "", spec.inputs, inputs)
      })
    ),
    ...Array.map(ApiGraph.loops(ApiGraph.fromNodes(workflow).graph), (nodes) =>
      OfflineProblem.cases.Loop.make({ nodes })
    )
  ]
}
