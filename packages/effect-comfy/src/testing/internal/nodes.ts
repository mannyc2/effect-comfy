/** The nodes of a workflow as the fake ComfyUI reads them, whatever else they hold. */
import { Array, HashSet, Option, Record, Result, Schema } from "effect"
import type * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"

export const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

/** The nodes of what a request sent as its workflow: none when that is no object. */
export const workflowOf = (prompt: unknown): ApiWorkflow.ApiWorkflow =>
  Option.getOrElse(decodeObject(prompt), () => ({}))

const decodeClassType = Schema.decodeUnknownOption(Schema.Struct({ class_type: Schema.String }))

const decodeInputs = Schema.decodeUnknownOption(Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Unknown) }))

/**
 * An input linked to another node's output, as the API format writes it:
 * `[node id, output index]`.
 */
export const decodeLink = Schema.decodeUnknownOption(Schema.Tuple([Schema.String, Schema.Finite]))

export const classTypeOf = (workflow: ApiWorkflow.ApiWorkflow, node: string): string =>
  Option.getOrElse(
    Option.flatMap(Record.get(workflow, node), (fields) =>
      Option.map(decodeClassType(fields), (decoded) => decoded.class_type)
    ),
    () => ""
  )

export const inputsOf = (workflow: ApiWorkflow.ApiWorkflow, node: string): Readonly<Record<string, unknown>> =>
  Option.getOrElse(
    Option.flatMap(Record.get(workflow, node), (fields) =>
      Option.map(decodeInputs(fields), (decoded) => decoded.inputs)
    ),
    () => ({})
  )

/**
 * The order the fake runs the nodes of a prompt that `onPrompt` plays: each
 * after the nodes its inputs link to, and otherwise in the workflow's order;
 * or only the nodes `from`, and those they link to.
 * A cycle, which ComfyUI refuses, runs in some order all the same.
 */
export const runOrder = (
  workflow: ApiWorkflow.ApiWorkflow,
  from: ReadonlyArray<string> = Record.keys(workflow)
): ReadonlyArray<string> => {
  const visit = (done: ReadonlyArray<string>, node: string, path: HashSet.HashSet<string>): ReadonlyArray<string> =>
    Array.contains(done, node) || HashSet.has(path, node) || !Record.has(workflow, node)
      ? done
      : Array.append(
          Array.reduce(
            Array.getSomes(
              Array.map(Record.values(inputsOf(workflow, node)), (value) =>
                Option.map(decodeLink(value), ([upstream]) => upstream)
              )
            ),
            done,
            (before, upstream) => visit(before, upstream, HashSet.add(path, node))
          ),
          node
        )
  const none: ReadonlyArray<string> = []
  return Array.reduce(from, none, (done, node) => visit(done, node, HashSet.empty()))
}

/**
 * What ComfyUI's `execution_error` reports as a node's `current_inputs`: each
 * input as a list of its values. The fake has the values of the inputs the
 * workflow sets; the others come from nodes it does not run for real.
 */
export const currentInputs = (workflow: ApiWorkflow.ApiWorkflow, node: string): Readonly<Record<string, unknown>> =>
  Record.filterMap(inputsOf(workflow, node), (value) =>
    Option.isSome(decodeLink(value)) ? Result.failVoid : Result.succeed([value])
  )
