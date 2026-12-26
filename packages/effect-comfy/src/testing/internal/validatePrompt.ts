/**
 * ComfyUI's `validate_prompt` (`execution.py`, v0.46.4), for the dry run: the
 * walk from each output node through the nodes it reads from, and the report
 * `POST /prompt` refuses a prompt with, over the problems the library's own
 * check (`internal/validation.ts`, as `ComfyPreflight` runs it) finds in each
 * node. Each problem is reported as the issue ComfyUI raises for it, with
 * ComfyUI's type, message, details and `extra_info`.
 *
 * Where it differs from ComfyUI:
 *
 * - It refuses a prompt when any output node it would run fails. ComfyUI
 *   queues the prompt when one passes, and runs those that pass.
 * - The library's check is stricter (its module doc lists how): what ComfyUI
 *   would take (`2.5` for an `INT`, which it cuts to 2, text for a `BOOLEAN`,
 *   an option a DynamicCombo does not have) is reported under the issue type
 *   of the nearest check ComfyUI makes, with the check's own reason where
 *   ComfyUI gives a Python exception's.
 * - It leaves the file a loader of ComfyUI's checks for itself (`LoadImage`'s
 *   `image`, `LoadVideo`'s `file`: `fileLoaders.ts`) to the fake, which makes
 *   the same check. It runs no other `VALIDATE_INPUTS`: another class's input
 *   that uploads takes one of its choices or a file uploaded since they were
 *   listed, or one in a folder or with an annotation, unchecked.
 * - Python's sets give ComfyUI's walk an order of its own, so a report's
 *   nodes and issues may come in another order, and a node whose link
 *   raises raises before its other links are followed. An exception has an
 *   empty traceback.
 */
import { Array, Option, Predicate, Record, Result, Schema, String } from "effect"
import * as Validation from "../../internal/validation.ts"
import type * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"
import * as NodeSpec from "../../workflow/NodeSpec.ts"
import * as FileLoaders from "./fileLoaders.ts"
import * as Python from "./python.ts"

/** One issue of a node, as ComfyUI sends it in `node_errors`. */
interface Issue {
  readonly type: string
  readonly message: string
  readonly details: string
  readonly extra_info: Readonly<Record<string, unknown>>
}

/** A node's entry in `node_errors`. */
interface NodeReport {
  readonly errors: ReadonlyArray<Issue>
  readonly dependent_outputs: ReadonlyArray<string>
  readonly class_type: string
}

/** ComfyUI's answer to a prompt it refuses, as `FakeComfy.Outcome.Reject` takes it. */
export interface Rejection {
  readonly errorType: string
  readonly message: string
  readonly details: string
  readonly extraInfo: Readonly<Record<string, unknown>>
  readonly nodeErrors: Readonly<Record<string, NodeReport>>
}

/** The node classes a prompt is checked against: as the library's check reads them, and as the server sent them. */
export interface Classes {
  readonly checked: Readonly<Record<string, Validation.Class>>
  readonly definitions: NodeSpec.ObjectInfo
}

/** The node classes of a `GET /object_info` answer. */
export const classesOf = (objectInfo: NodeSpec.ObjectInfo): Classes => ({
  checked: Record.map(NodeSpec.fromObjectInfo(objectInfo), (spec) => Validation.fromSpec(spec)),
  definitions: objectInfo
})

const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> =>
  Option.getOrElse(decodeObject(value), () => ({}))

const titleOf = (value: unknown): Option.Option<unknown> =>
  Option.flatMap(Record.get(fieldsOf(value), "_meta"), (meta) => Record.get(fieldsOf(meta), "title"))

const classTypeOf = (value: unknown): Option.Option<string> =>
  Option.filter(Record.get(fieldsOf(value), "class_type"), (classType) => Predicate.isString(classType))

// `validate_prompt`'s first pass: a node with no `class_type`, or of a class
// the server lacks, refuses the prompt at once, the first in the workflow's order.
const missingClass = (classes: Classes, workflow: ApiWorkflow.ApiWorkflow): Option.Option<Rejection> =>
  Array.findFirst(Record.toEntries(workflow), ([id, value]): Option.Option<Rejection> => {
    const title = titleOf(value)
    return Option.match(Record.get(fieldsOf(value), "class_type"), {
      onNone: () =>
        Option.some({
          errorType: "missing_node_type",
          message: `Node '${Option.match(
            Option.filter(title, (text) => Python.truthy(text)),
            { onNone: () => `ID #${id}`, onSome: (text) => Python.str(text) }
          )}' has no class_type. The workflow may be corrupted or a custom node is missing.`,
          details: `Node ID '#${id}'`,
          extraInfo: { node_id: id, class_type: null, node_title: Option.getOrNull(title) },
          nodeErrors: {}
        }),
      onSome: (classType) => {
        if (Predicate.isString(classType) && Record.has(classes.checked, classType)) {
          return Option.none()
        }
        const nodeTitle = Option.getOrElse(title, () => classType)
        return Option.some({
          errorType: "missing_node_type",
          message: `Node '${Python.str(nodeTitle)}' not found. The custom node may not be installed.`,
          details: `Node ID '#${id}'`,
          extraInfo: { node_id: id, class_type: classType, node_title: nodeTitle },
          nodeErrors: {}
        })
      }
    })
  })

/**
 * The output nodes ComfyUI runs of a workflow: those whose class is an
 * output node, among `targets` when the request named some, in the
 * workflow's order.
 */
export const outputNodes = (
  classes: Classes,
  workflow: ApiWorkflow.ApiWorkflow,
  targets: ReadonlyArray<string> | undefined
): ReadonlyArray<string> =>
  Array.filter(
    Record.keys(workflow),
    (id) =>
      (targets === undefined || Array.contains(targets, id)) &&
      Option.exists(
        Option.flatMap(classTypeOf(Option.getOrUndefined(Record.get(workflow, id))), (classType) =>
          Record.get(classes.checked, classType)
        ),
        (nodeClass) => nodeClass.outputNode === true
      )
  )

// -----------------------------------------------------------------------------
// What an input is, as the server defines it
// -----------------------------------------------------------------------------

interface Fields {
  readonly required: Readonly<Record<string, unknown>>
  readonly optional: Readonly<Record<string, unknown>>
}

// The definition of an input by its full name, as the server sent it: one of
// the class's own, or one a dynamic input expands into for the node's values
// (an option's input, a row's field, a copy of a template).
const definitionAt = (
  fields: Fields,
  prefix: string,
  name: string,
  values: Readonly<Record<string, unknown>>
): Option.Option<unknown> =>
  Array.findFirst([...Record.toEntries(fields.required), ...Record.toEntries(fields.optional)], ([own, raw]) => {
    const full = `${prefix}${own}`
    if (full === name) {
      return Option.some(raw)
    }
    if (!String.startsWith(name, `${full}.`)) {
      return Option.none()
    }
    const rest = String.slice(name, full.length + 1)
    const spec = NodeSpec.inputSlot(own, raw, true).spec
    if (NodeSpec.InputSpec.guards.DynamicCombo(spec)) {
      return Option.flatMap(
        Array.findFirst(spec.options, (option) => Option.exists(Record.get(values, full), (key) => key === option.key)),
        (option) => definitionAt(option, `${full}.`, name, values)
      )
    }
    if (NodeSpec.InputSpec.guards.DynamicGroup(spec)) {
      const row = Option.getOrElse(Array.head(String.split(rest, ".")), () => "")
      return definitionAt(spec, `${full}.${row}.`, name, values)
    }
    if (NodeSpec.InputSpec.guards.Autogrow(spec)) {
      // Each copy is defined by the template, which may be a dynamic input itself.
      const [copy] = String.split(rest, ".")
      return Array.contains(NodeSpec.autogrowNames(spec.names), copy)
        ? definitionAt({ required: { [copy]: spec.template }, optional: {} }, `${full}.`, name, values)
        : Option.none()
    }
    return Option.none()
  })

// What ComfyUI reports as an input's `input_config`: its type and options,
// `{}` when its definition has none.
const configOf = (raw: unknown): unknown => (Array.isArray(raw) && raw.length === 1 ? [raw[0], {}] : raw)

// -----------------------------------------------------------------------------
// One node's problems, as ComfyUI's issues
// -----------------------------------------------------------------------------

// A value of an input of choices that is none of them, as the check found it.
interface Missed {
  readonly _tag: "Missed"
  readonly miss: Validation.Miss
}

type Found = Validation.OfflineProblem | Missed

const isMissed = (found: Found): found is Missed => Predicate.isTagged(found, "Missed")

const nodeOfFound = (found: Found): Option.Option<string> =>
  isMissed(found)
    ? Option.some(found.miss.nodeId)
    : // The walk finds a loop itself, as ComfyUI does.
      Validation.OfflineProblem.guards.Loop(found)
      ? Option.none()
      : Option.some(found.nodeId)

// A list value, which a workflow holds as `{ "__value__": [...] }`.
const decodeWrapped = Schema.decodeUnknownOption(Schema.Struct({ __value__: Schema.Unknown }))

const unwrapped = (value: unknown): unknown =>
  Option.match(decodeWrapped(value), { onNone: () => value, onSome: ({ __value__: inner }) => inner })

// More choices than this, and ComfyUI leaves them out of its report.
const MAX_REPORTED_CHOICES = 20

// The reason a value is not of the kind its input takes, in place of the
// exception Python's `int()` or `float()` would raise.
const kinds: Readonly<Record<string, string>> = {
  INT: "a whole number",
  FLOAT: "a number",
  STRING: "text",
  BOOLEAN: "true or false"
}

// The last part of a dynamic input's name, which ComfyUI's report of a
// missing input gives as its details.
const lastPart = (name: string): string => Option.getOrElse(Array.last(String.split(name, ".")), () => name)

// A value of an input that is not among its choices. ComfyUI reports all
// the values of one input in one issue.
interface NotInList {
  readonly input: string
  readonly value: unknown
}

// What a problem says: an issue, or a value not among its input's choices,
// which goes into the issue of its input.
type Said = Result.Result<Issue, NotInList>

const issue = (said: Issue): ReadonlyArray<Said> => [Result.succeed(said)]

const notInList = (input: string, value: unknown): ReadonlyArray<Said> => [Result.fail({ input, value })]

const missing = (input: string): ReadonlyArray<Said> =>
  issue({
    type: "required_input_missing",
    message: "Required input is missing",
    details: lastPart(input),
    extra_info: { input_name: input }
  })

const invalidDynamicInput = (key: string, details: string): Issue => ({
  type: "invalid_dynamic_input",
  message: "Invalid dynamic input",
  details,
  extra_info: { input_name: key }
})

/** A Python exception a node's check raised: its type, and `str()` of it. */
interface Raised {
  readonly type: string
  readonly message: string
}

const keyError = (key: unknown): Raised => ({ type: "KeyError", message: Python.repr(key) })

// Python's name for the type of a value read from JSON.
const pythonType = (value: unknown): string =>
  value === null || value === undefined
    ? "NoneType"
    : Predicate.isBoolean(value)
      ? "bool"
      : Predicate.isNumber(value)
        ? Number.isSafeInteger(value)
          ? "int"
          : "float"
        : Predicate.isString(value)
          ? "str"
          : Array.isArray(value)
            ? "list"
            : "dict"

// A problem with the rows of a DynamicGroup, which ComfyUI finds as it
// expands the node's inputs.
type RowProblem = Extract<
  Validation.OfflineProblem,
  { readonly _tag: "UnknownRowInput" | "TooManyRows" | "TooFewRows" }
>

const groupOf = (problem: RowProblem): string =>
  Validation.OfflineProblem.guards.UnknownRowInput(problem) ? problem.group : problem.input

/** What the walk needs to know of one node. */
interface Facts {
  /** An input of a DynamicGroup ComfyUI refuses, which ends the node's check before anything else. */
  readonly dynamic: Option.Option<Issue>
  /** What a link the node's check cannot follow raised, which ends its check too. */
  readonly raised: Option.Option<Raised>
  readonly issues: ReadonlyArray<Issue>
  /** The links ComfyUI follows from the node. */
  readonly links: ReadonlyArray<{ readonly input: string; readonly source: string; readonly value: unknown }>
  /** An input's `input_config`, or `null` for one the class does not declare. */
  readonly config: (input: string) => unknown
}

const factsOf = (
  classes: Classes,
  nodes: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  id: string,
  found: ReadonlyArray<Found>,
  isUploaded: (name: string) => boolean
): Facts => {
  const node = Record.get(nodes, id)
  const classType = Option.match(node, { onNone: () => "", onSome: (each) => each.class_type })
  const values = Option.match(node, { onNone: () => ({}), onSome: (each) => each.inputs })
  const definition = Option.map(Record.get(classes.definitions, classType), (each) => ({
    required: each.input.required ?? {},
    optional: each.input.optional ?? {}
  }))
  const rawAt = (input: string) => Option.flatMap(definition, (fields) => definitionAt(fields, "", input, values))
  const specAt = (input: string) => Option.map(rawAt(input), (raw) => NodeSpec.inputSlot(input, raw, true).spec)
  const config = (input: string) => Option.getOrNull(Option.map(rawAt(input), (raw) => configOf(raw)))
  const valueOf = (input: string) => Option.getOrUndefined(Record.get(values, input))
  const withConfig = (input: string, extra: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({
    input_name: input,
    input_config: config(input),
    ...extra
  })
  const number = (input: string, value: number) =>
    Option.exists(specAt(input), (spec) => NodeSpec.InputSpec.guards.Float(spec))
      ? Python.floatRepr(value)
      : Python.repr(value)
  const choicesOf = (input: string): ReadonlyArray<unknown> =>
    Option.match(specAt(input), {
      onNone: () => [],
      onSome: (spec) =>
        NodeSpec.InputSpec.guards.Combo(spec)
          ? spec.options
          : NodeSpec.InputSpec.guards.DynamicCombo(spec)
            ? Array.map(spec.options, (option) => option.key)
            : []
    })
  const conversion = (input: string, type: string, value: unknown, reason: string): ReadonlyArray<Said> =>
    issue({
      type: "invalid_input_type",
      message: `Failed to convert an input value to a ${type} value`,
      details: `${input}, ${Python.str(value)}, ${reason}`,
      extra_info: withConfig(input, { received_value: value, exception_message: reason })
    })

  const problems = Array.filter(found, (each): each is Validation.OfflineProblem => !isMissed(each))
  const saidOf = (each: Found): ReadonlyArray<Said> =>
    isMissed(each)
      ? // The fake checks for a loader's file, and the choices were listed
        // before the run uploaded any.
        FileLoaders.checksFile(classType, each.miss.input) ||
        (each.miss.files === "upload" && Predicate.isString(each.miss.value) && isUploaded(each.miss.value))
        ? []
        : notInList(each.miss.input, each.miss.value)
      : Validation.OfflineProblem.match(each, {
          UnknownNodeClass: () => [],
          MissingInput: ({ input }) => missing(input),
          TooFewCopies: ({ missing: names }) => Array.flatMap(names, (input) => missing(input)),
          WrongKind: ({ input, type, value }) =>
            Option.match(Record.get(kinds, type), {
              onNone: () => notInList(input, value),
              onSome: (kind) => conversion(input, type, value, `${Python.repr(value)} is not ${kind}`)
            }),
          NotInteger: ({ input, value }) =>
            conversion(input, "INT", value, `${Python.floatRepr(value)} is not a whole number`),
          BelowMin: ({ input, min, value }) =>
            issue({
              type: "value_smaller_than_min",
              message: `Value ${number(input, value)} smaller than min of ${number(input, min)}`,
              details: input,
              extra_info: withConfig(input, { received_value: value })
            }),
          AboveMax: ({ input, max, value }) =>
            issue({
              type: "value_bigger_than_max",
              message: `Value ${number(input, value)} bigger than max of ${number(input, max)}`,
              details: input,
              extra_info: withConfig(input, { received_value: value })
            }),
          // A `Missed` says so, with the value as it was given.
          UnknownChoice: () => [],
          UnknownOption: ({ input, value }) => notInList(input, value),
          MalformedLink: ({ input }) => {
            const value = valueOf(input)
            // A list of two raises as ComfyUI follows it (`raised`). One in a `__value__` it takes, and then reads
            // as a link when it runs it, which can end its worker: here it is refused, to say so in time.
            return Array.isArray(value) && value.length === 2
              ? []
              : issue({
                  type: "bad_linked_input",
                  message: "Bad linked input, must be a length-2 list of [node_id, slot_index]",
                  details: input,
                  extra_info: withConfig(input, { received_value: value })
                })
          },
          MissingSource: () => [],
          MissingOutput: () => [],
          TypeMismatch: ({ expected, input, received }) =>
            issue({
              type: "return_type_mismatch",
              message: "Return type mismatch between linked nodes",
              details: `${input}, received_type(${received}) mismatch input_type(${expected})`,
              extra_info: withConfig(input, { received_type: received, linked_node: valueOf(input) })
            }),
          Loop: () => [],
          TooFewRows: () => [],
          TooManyRows: () => [],
          UnknownRowInput: () => []
        })
  const said = Array.flatMap(found, (each) => saidOf(each))
  const ofInput = (input: string) =>
    Array.filterMap(said, (other) =>
      Result.isFailure(other) && other.failure.input === input ? Result.succeed(other.failure.value) : Result.failVoid
    )
  const issues = Array.filterMap(said, (each, index): Result.Result<Issue, void> => {
    if (Result.isSuccess(each)) {
      return Result.succeed(each.success)
    }
    const { input } = each.failure
    // The issue of an input stands where its first value not in the list did.
    const first = Array.findFirstIndex(said, (other) => Result.isFailure(other) && other.failure.input === input)
    if (!Option.contains(first, index)) {
      return Result.failVoid
    }
    const options = choicesOf(input)
    const many = options.length > MAX_REPORTED_CHOICES
    return Result.succeed({
      type: "value_not_in_list",
      message: "Value not in list",
      details: `${input}: ${Array.join(
        Array.map(ofInput(input), (value) => Python.repr(value)),
        ", "
      )} not in ${many ? `(list of length ${options.length})` : Python.repr(options)}`,
      extra_info: {
        input_name: input,
        input_config: many ? null : config(input),
        received_value: unwrapped(valueOf(input))
      }
    })
  })

  // A link ComfyUI cannot follow: a list of two whose node is not there,
  // whose slot is not a whole number, or that names an output past the
  // class's last. Python raises as the node's check looks it up.
  const raised = Array.findFirst(problems, (problem): Option.Option<Raised> => {
    if (Validation.OfflineProblem.guards.MissingSource(problem)) {
      return Option.some(keyError(problem.source))
    }
    if (Validation.OfflineProblem.guards.MissingOutput(problem)) {
      return Option.some({ type: "IndexError", message: "tuple index out of range" })
    }
    if (!Validation.OfflineProblem.guards.MalformedLink(problem)) {
      return Option.none()
    }
    const value = valueOf(problem.input)
    if (!Array.isArray(value) || value.length !== 2) {
      return Option.none()
    }
    const [source, slot] = value
    if (!Predicate.isString(source) || !Record.has(nodes, source)) {
      return Option.some(keyError(source))
    }
    return Option.some({
      type: "TypeError",
      message: `tuple indices must be integers or slices, not ${pythonType(slot)}`
    })
  })

  // The input of a DynamicGroup ComfyUI refuses as it expands the node's
  // inputs: in the first group the check found wrong, the first of the
  // node's inputs whose key names no row's field or a row past the last, or
  // else the number of rows.
  const rowProblems = Array.filter(
    problems,
    (problem): problem is RowProblem =>
      Validation.OfflineProblem.guards.UnknownRowInput(problem) ||
      Validation.OfflineProblem.guards.TooManyRows(problem) ||
      Validation.OfflineProblem.guards.TooFewRows(problem)
  )
  const dynamic = Option.flatMap(Array.head(rowProblems), (first): Option.Option<Issue> => {
    const group = groupOf(first)
    const ofGroup = Array.filter(rowProblems, (problem) => groupOf(problem) === group)
    const range = Option.getOrElse(
      Option.flatMap(specAt(group), (spec) =>
        NodeSpec.InputSpec.guards.DynamicGroup(spec) ? Option.some({ min: spec.min, max: spec.max }) : Option.none()
      ),
      () => ({ min: 0, max: 0 })
    )
    const unknown = Array.filterMap(ofGroup, (problem) =>
      Validation.OfflineProblem.guards.UnknownRowInput(problem) ? Result.succeed(problem.input) : Result.failVoid
    )
    const pastLast = (key: string) =>
      String.startsWith(key, `${group}.`) &&
      Option.exists(
        Python.int(Option.getOrElse(Array.head(String.split(String.slice(key, group.length + 1), ".")), () => "")),
        (row) => row >= range.max
      )
    return Option.match(
      Array.findFirst(Record.keys(values), (key) => Array.contains(unknown, key) || pastLast(key)),
      {
        onSome: (key) =>
          Option.some(
            invalidDynamicInput(
              key,
              Array.contains(unknown, key)
                ? `Invalid DynamicGroup input key '${key}'; expected '${group}.<index>.<template field>'.`
                : `DynamicGroup input '${key}' exceeds the index limit of ${range.max - 1} (max=${range.max}).`
            )
          ),
        onNone: () =>
          Option.map(
            Array.findFirst(ofGroup, (problem) =>
              Validation.OfflineProblem.guards.TooFewRows(problem) ? Option.some(problem) : Option.none()
            ),
            ({ rows }) =>
              invalidDynamicInput(
                group,
                `DynamicGroup input '${group}' received ${rows} rows; expected between ${range.min} and ${range.max}.`
              )
          )
      }
    )
  })

  // ComfyUI does not follow a link whose type does not fit, nor one of an
  // input the class does not declare.
  const mismatched = Array.filterMap(problems, (problem) =>
    Validation.OfflineProblem.guards.TypeMismatch(problem) ? Result.succeed(problem.input) : Result.failVoid
  )
  return {
    dynamic,
    raised,
    issues,
    links: Array.filterMap(Record.toEntries(values), ([input, value]) => {
      if (!Array.isArray(value) || value.length !== 2 || Array.contains(mismatched, input)) {
        return Result.failVoid
      }
      const [source] = value
      return Predicate.isString(source) && Record.has(nodes, source) && Option.isSome(rawAt(input))
        ? Result.succeed({ input, source, value })
        : Result.failVoid
    }),
    config
  }
}

// -----------------------------------------------------------------------------
// The walk
// -----------------------------------------------------------------------------

interface Checked {
  readonly valid: boolean
  readonly issues: ReadonlyArray<Issue>
}

// A link as the library's check reads it. Python takes a slot below 0 from the
// end of the source's outputs, and `True` as 1, which that check refuses: such
// a slot becomes the one it stands for, or one past the last when it is below
// the first.
const withPythonSlot = (
  classes: Classes,
  nodes: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  value: unknown
): unknown => {
  if (!Array.isArray(value) || value.length !== 2) {
    return value
  }
  const [source, slot] = value
  const asInt = Predicate.isBoolean(slot) ? (slot ? 1 : 0) : slot
  if (!Predicate.isString(source) || !Predicate.isNumber(asInt) || !Number.isInteger(asInt)) {
    return value
  }
  const sourceClass = Option.flatMap(Record.get(nodes, source), (node) => Record.get(classes.checked, node.class_type))
  return Option.match(sourceClass, {
    onNone: () => value,
    onSome: ({ outputs }) => {
      const index = asInt < 0 ? asInt + outputs.length : asInt
      return [source, index < 0 ? outputs.length : index]
    }
  })
}

/**
 * What ComfyUI's `POST /prompt` answers `workflow` with, sent with `targets`
 * as its `partial_execution_targets`, when it refuses it: the first node of
 * no known class, or that no output node is left to run, or else every
 * output node that fails, each with the nodes it reads from that fail.
 * `isUploaded` says whether a file name, as a loader takes it, is that of a
 * file uploaded since the server listed its classes.
 */
export const validatePrompt = (
  classes: Classes,
  workflow: ApiWorkflow.ApiWorkflow,
  targets: ReadonlyArray<string> | undefined,
  isUploaded: (name: string) => boolean
): Option.Option<Rejection> => {
  const unknownClass = missingClass(classes, workflow)
  if (Option.isSome(unknownClass)) {
    return unknownClass
  }
  const outputs = outputNodes(classes, workflow, targets)
  if (Array.isReadonlyArrayEmpty(outputs)) {
    return Option.some({
      errorType: "prompt_no_outputs",
      message: "Prompt has no outputs",
      details: "",
      extraInfo: {},
      nodeErrors: {}
    })
  }
  const nodes: Readonly<Record<string, ApiWorkflow.ApiNode>> = Record.getSomes(
    Record.map(workflow, (value) =>
      Option.map(classTypeOf(value), (classType) => ({
        class_type: classType,
        inputs: fieldsOf(Option.getOrUndefined(Record.get(fieldsOf(value), "inputs")))
      }))
    )
  )
  const classTypeIn = (id: string) =>
    Option.match(Record.get(nodes, id), { onNone: () => "", onSome: (node) => node.class_type })
  const problems = Array.groupBy(
    Array.getSomes(
      Array.map(
        Validation.check(
          Record.map(nodes, (node) => ({
            ...node,
            inputs: Record.map(node.inputs, (value) => withPythonSlot(classes, nodes, value))
          })),
          (classType) => Record.get(classes.checked, classType),
          [],
          (miss): Missed => ({ _tag: "Missed", miss })
        ),
        (found) => Option.map(nodeOfFound(found), (node) => ({ node, found }))
      )
    ),
    (each) => each.node
  )
  const factsAt = (id: string) =>
    factsOf(
      classes,
      nodes,
      id,
      Option.match(Record.get(problems, id), {
        onNone: () => [],
        onSome: (all) => Array.map(all, (each) => each.found)
      }),
      (name) => isUploaded(name)
    )

  // Each node checked, in the order its check ended, as ComfyUI's `validated` dict.
  const validated = new Map<string, Checked>()
  const walk = (id: string, visiting: ReadonlyArray<string>): Result.Result<Checked, Raised> => {
    const done = validated.get(id)
    if (done !== undefined) {
      return Result.succeed(done)
    }
    const start = Array.findFirstIndex(visiting, (each) => each === id)
    if (Option.isSome(start)) {
      const path = [...Array.drop(visiting, start.value), id]
      const cycle = Array.dedupe(path)
      const details = Array.join(
        Array.map(path, (each) => `${each} (${classTypeIn(each)})`),
        " -> "
      )
      const issueOf = (node: string): Issue => ({
        type: "dependency_cycle",
        message: "Dependency cycle detected",
        details,
        extra_info: { node_id: node, cycle_nodes: cycle }
      })
      for (const node of cycle) {
        validated.set(node, { valid: false, issues: [issueOf(node)] })
      }
      return Result.succeed({ valid: false, issues: [issueOf(id)] })
    }
    const facts = factsAt(id)
    if (Option.isSome(facts.dynamic)) {
      const checked = { valid: false, issues: [facts.dynamic.value] }
      validated.set(id, checked)
      return Result.succeed(checked)
    }
    if (Option.isSome(facts.raised)) {
      return Result.fail(facts.raised.value)
    }
    let linksValid = true
    for (const link of facts.links) {
      const inner = walk(link.source, [...visiting, id])
      if (Result.isFailure(inner)) {
        // The node that links to it reports what it raised, on it.
        linksValid = false
        validated.set(link.source, {
          valid: false,
          issues: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: inner.failure.message,
              extra_info: {
                input_name: link.input,
                input_config: facts.config(link.input),
                exception_message: inner.failure.message,
                exception_type: inner.failure.type,
                traceback: [],
                linked_node: link.value
              }
            }
          ]
        })
      } else if (!inner.success.valid) {
        linksValid = false
      }
    }
    // A cycle found below the node may have reported on it already.
    const before = validated.get(id) ?? { valid: true, issues: [] }
    const checked = {
      valid: before.valid && linksValid && Array.isReadonlyArrayEmpty(facts.issues),
      issues: [...before.issues, ...facts.issues]
    }
    validated.set(id, checked)
    return Result.succeed(checked)
  }

  const reports = new Map<string, NodeReport>()
  const refusedFor: Array<Issue> = []
  let failed = false
  for (const output of outputs) {
    const checked = Result.getOrElse(walk(output, []), (raised) => {
      const exception = {
        valid: false,
        issues: [
          {
            type: "exception_during_validation",
            message: "Exception when validating node",
            details: raised.message,
            extra_info: { exception_type: raised.type, traceback: [] }
          }
        ]
      }
      validated.set(output, exception)
      return exception
    })
    if (checked.valid) {
      continue
    }
    failed = true
    refusedFor.push(...checked.issues)
    // As in ComfyUI, an output that fails is a dependent output of every node
    // checked so far whose own check failed, for this output or another.
    for (const [node, result] of validated) {
      if (!result.valid && Array.isReadonlyArrayNonEmpty(result.issues)) {
        const report = reports.get(node)
        reports.set(node, {
          errors: report?.errors ?? result.issues,
          dependent_outputs: [...(report?.dependent_outputs ?? []), output],
          class_type: classTypeIn(node)
        })
      }
    }
  }
  return failed
    ? Option.some({
        errorType: "prompt_outputs_failed_validation",
        message: "Prompt outputs failed validation",
        details: Array.join(
          Array.map(refusedFor, (reason) => `${reason.message}: ${reason.details}`),
          "\n"
        ),
        extraInfo: {},
        nodeErrors: Record.fromEntries(reports)
      })
    : Option.none()
}
