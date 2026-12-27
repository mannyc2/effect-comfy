/** What ComfyUI would refuse a workflow for, as far as its node classes tell. The library checks that before a run. */
import { Array, Effect, Option, Record, Predicate } from "effect"
import { ComfyPreflight } from "effect-comfy"
import { DryRun } from "effect-comfy/testing"
import { ApiWorkflow, type NodeSpec, WorkflowProblem } from "effect-comfy/workflow"
import { withLayer } from "../app/withLayer.ts"
import type { Problem } from "../data/Doc.ts"

type Found = WorkflowProblem.WorkflowProblem

// Only the server that is to run it knows its files.
const isOfServer = (problem: Found): boolean =>
  Predicate.isTagged(problem, "MissingModel") || Predicate.isTagged(problem, "MissingInputFile")

const nodeOf = (problem: Found): Option.Option<string> =>
  "nodeId" in problem ? Option.fromNullishOr(problem.nodeId) : Option.none()
const inputOf = (problem: Found): Option.Option<string> =>
  "input" in problem ? Option.fromNullishOr(problem.input) : Option.none()

export const problemsOf = Effect.fnUntraced(function* (options: {
  readonly workflow: ApiWorkflow.ApiWorkflow
  readonly definitions: NodeSpec.ObjectInfo
  /** The classes that nothing but the workflow's file tells of. */
  readonly guessed: ReadonlyArray<string>
}) {
  const { definitions, guessed, workflow } = options
  const classes = Array.map(Record.values(workflow), ({ class_type: name }) => name)
  const objectInfo = Record.filter(definitions, (_, name) => Array.contains(classes, name))
  const { problems } = yield* withLayer(ComfyPreflight.check(workflow), DryRun.layer({ objectInfo }))
  const isGuessed = (node: string): boolean =>
    Option.exists(Record.get(workflow, node), ({ class_type: name }) => Array.contains(guessed, name))
  /** The node that an input is linked to. */
  const sourceOf = (node: string, input: string): Option.Option<string> =>
    Option.map(
      Option.flatMap(
        Option.flatMap(Record.get(workflow, node), ({ inputs }) => Record.get(inputs, input)),
        (value) => ApiWorkflow.followLink(workflow, value)
      ),
      ({ id }) => id
    )
  // What is only guessed of a class says nothing against a workflow with it.
  const isSure = (problem: Found): boolean =>
    Option.match(nodeOf(problem), {
      onNone: () => Array.isReadonlyArrayEmpty(guessed),
      onSome: (node) =>
        !isGuessed(node) &&
        !Option.exists(
          Option.flatMap(inputOf(problem), (input) => sourceOf(node, input)),
          (source) => isGuessed(source)
        )
    })
  return Array.map(
    Array.filter(problems, (problem) => !isOfServer(problem) && isSure(problem)),
    (problem): Problem => ({
      ...Record.getSomes({ node: nodeOf(problem), input: inputOf(problem) }),
      text: WorkflowProblem.describe(problem)
    })
  )
})
