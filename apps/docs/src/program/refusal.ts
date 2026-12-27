/**
 * Why ComfyUI refuses a workflow, written as it writes it: a class it doesn't
 * have, an input that is missing, a number out of its range, a file or a choice
 * that isn't in the list.
 */
import { Array, Option, Predicate, Record, Schema } from "effect"
import { FakeComfy } from "effect-comfy/testing"
import type { ApiWorkflow, NodeSpec } from "effect-comfy/workflow"

const Config = Schema.Struct({
  min: Schema.optional(Schema.Finite),
  max: Schema.optional(Schema.Finite),
  /** The input takes a file that someone uploaded, which the fake one checks itself. */
  image_upload: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Array(Schema.Union([Schema.String, Schema.Finite, Schema.Boolean])))
})
// `["INT", { "min": 1 }]`, or `[["euler", "ddim"], {}]` as classes of old write a list.
const RawInput = Schema.Union([
  Schema.Tuple([Schema.String]),
  Schema.Tuple([Schema.String, Config]),
  Schema.TupleWithRest(Schema.Tuple([Schema.Array(Schema.String)]), [Schema.Unknown])
])
const readInput = Schema.decodeUnknownOption(RawInput)
const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Int]))

interface Issue {
  readonly type: string
  readonly message: string
  readonly details: string
  readonly extra_info: Record.ReadonlyRecord<string, unknown>
}

const listed = (options: ReadonlyArray<string | number | boolean>): string =>
  options.length > 20
    ? `(list of length ${options.length})`
    : `[${Array.join(
        Array.map(options, (each) => (Predicate.isString(each) ? `'${each}'` : `${each}`)),
        ", "
      )}]`

/** What is wrong with one value. */
const issueOf = (name: string, raw: unknown, value: unknown): Option.Option<Issue> =>
  Option.flatMap(readInput(raw), (input) => {
    const [type, second] = input
    const config = Predicate.isObject(second) ? Schema.decodeOption(Config)(second) : Option.none()
    const { image_upload: isUpload, max, min, options } = Option.getOrElse(config, (): typeof Config.Type => ({}))
    const choices = Predicate.isString(type) ? options : type
    const about = { input_name: name, input_config: raw, received_value: value }
    if (Predicate.isNumber(value) && min !== undefined && value < min) {
      return Option.some({
        type: "value_smaller_than_min",
        message: `Value ${value} smaller than min of ${min}`,
        details: name,
        extra_info: about
      })
    }
    if (Predicate.isNumber(value) && max !== undefined && value > max) {
      return Option.some({
        type: "value_bigger_than_max",
        message: `Value ${value} bigger than max of ${max}`,
        details: name,
        extra_info: about
      })
    }
    if (isUpload !== true && choices !== undefined && !Array.some(choices, (each) => each === value)) {
      return Option.some({
        type: "value_not_in_list",
        message: "Value not in list",
        details: `${name}: '${globalThis.String(value)}' not in ${listed(choices)}`,
        extra_info: about
      })
    }
    return Option.none()
  })

const issuesOf = (
  definition: NodeSpec.NodeDefinition,
  inputs: Record.ReadonlyRecord<string, unknown>
): ReadonlyArray<Issue> => {
  const required = Record.toEntries(definition.input.required ?? {})
  const optional = Array.filter(Record.toEntries(definition.input.optional ?? {}), ([name]) => Record.has(inputs, name))
  return Array.getSomes(
    Array.map([...required, ...optional], ([name, raw]) =>
      Option.match(Record.get(inputs, name), {
        onNone: () =>
          Option.some({
            type: "required_input_missing",
            message: "Required input is missing",
            details: name,
            extra_info: { input_name: name }
          }),
        onSome: (value) => (isLink(value) ? Option.none() : issueOf(name, raw, value))
      })
    )
  )
}

/** The nodes that one needs, itself among them. */
const upstream = (
  workflow: ApiWorkflow.ApiWorkflow,
  id: string,
  seen: ReadonlyArray<string> = []
): ReadonlyArray<string> =>
  Array.contains(seen, id)
    ? seen
    : Option.match(Record.get(workflow, id), {
        onNone: () => seen,
        onSome: ({ inputs }) =>
          Array.reduce(Record.values(inputs), [...seen, id], (all: ReadonlyArray<string>, value) =>
            isLink(value) ? upstream(workflow, value[0], all) : all
          )
      })

/** The refusal, for a workflow that ComfyUI wouldn't run any part of. */
export const refusalOf = (
  classes: NodeSpec.ObjectInfo,
  workflow: ApiWorkflow.ApiWorkflow
): Option.Option<FakeComfy.Outcome> => {
  const nodes = Record.toEntries(workflow)
  const unknown = Array.findFirst(nodes, ([, { class_type: type }]) => !Record.has(classes, type))
  if (Option.isSome(unknown)) {
    const [id, { _meta, class_type: type }] = unknown.value
    return Option.some(
      FakeComfy.Outcome.cases.Reject.make({
        errorType: "missing_node_type",
        message: `Node '${type}' not found. The custom node may not be installed.`,
        details: `Node ID '#${id}'`,
        extraInfo: { node_id: id, class_type: type, node_title: _meta?.title ?? type }
      })
    )
  }
  const outputs = Array.filter(nodes, ([, { class_type: type }]) =>
    Option.exists(Record.get(classes, type), ({ output_node: isOutput }) => isOutput === true)
  )
  const needs = Array.map(outputs, ([id]) => ({ id, nodes: upstream(workflow, id) }))
  const wrong = Array.getSomes(
    Array.map(nodes, ([id, { class_type: type, inputs }]) => {
      const issues = Option.match(Record.get(classes, type), {
        onNone: () => [],
        onSome: (definition) => issuesOf(definition, inputs)
      })
      const dependent = Array.map(
        Array.filter(needs, (each) => Array.contains(each.nodes, id)),
        (each) => each.id
      )
      return issues.length > 0 && dependent.length > 0
        ? Option.some([id, { errors: issues, dependent_outputs: dependent, class_type: type }] as const)
        : Option.none()
    })
  )
  const isRunnable = Array.some(needs, (each) => !Array.some(wrong, ([id]) => Array.contains(each.nodes, id)))
  if (outputs.length === 0) {
    return Option.some(
      FakeComfy.Outcome.cases.Reject.make({ errorType: "prompt_no_outputs", message: "Prompt has no outputs" })
    )
  }
  // The nodes that save something say here what they lack themselves, and only among the nodes what others do.
  const own = Array.flatMap(wrong, ([id, { errors }]) =>
    Array.some(outputs, ([output]) => output === id) ? errors : []
  )
  return isRunnable
    ? Option.none()
    : Option.some(
        FakeComfy.Outcome.cases.Reject.make({
          errorType: "prompt_outputs_failed_validation",
          message: "Prompt outputs failed validation",
          details: Array.join(
            Array.map(own, ({ details, message }) => `${message}: ${details}`),
            "\n"
          ),
          nodeErrors: Record.fromEntries(wrong)
        })
      )
}
