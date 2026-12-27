/** Draws the workflow of a program as ComfyUI's editor does, for the page to show it under the code. */
import { Array, Effect, Option, Predicate, Record } from "effect"
import { Layout, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { type ApiWorkflow, EditorWorkflow, WorkflowProblem } from "effect-comfy/workflow"
import type { Specs } from "../../src/engine/code.ts"
import { open } from "../../src/engine/open.ts"
import { placementOf } from "../../src/engine/placement.ts"
import { framed } from "../../src/engine/placing.ts"
import { linksIn } from "../../src/program/links.ts"
import type { Graph } from "../../src/program/Output.ts"

/** It is as wide as the code and not as high. */
const room = { width: 1500, height: 560 }

const picture = { width: 1024, height: 1024 }

/** Whether the editor can't hold an input because it is a list, such as the boxes of a layout node. */
const isList = (workflow: ApiWorkflow.ApiWorkflow, problem: WorkflowProblem.WorkflowProblem): boolean =>
  WorkflowProblem.WorkflowProblem.guards.Unplaceable(problem) &&
  Option.exists(
    Option.flatMap(Record.get(workflow, problem.nodeId), ({ inputs }) => Record.get(inputs, problem.input)),
    (value) => Predicate.hasProperty(value, "__value__")
  )

export const graphOf = Effect.fnUntraced(function* (options: {
  readonly workflow: ApiWorkflow.ApiWorkflow
  /** The code as a page shows it. */
  readonly source: string
  readonly specs: Specs
  /** The address of the picture that it makes, if it is run. */
  readonly made: Option.Option<string>
}) {
  const { made, source, specs, workflow } = options
  // The drawing goes without such a list, which the code above it has. Any other problem is the program's mistake.
  const editor = yield* Effect.catchIf(
    EditorWorkflow.fromApi(workflow, specs),
    ({ problems }) => Array.every(problems, (problem) => isList(workflow, problem)),
    () => EditorWorkflow.fromApi(workflow, specs, { unplaceable: "drop" })
  )
  const view = yield* WorkflowView.make(editor, specs)
  const saver = Array.findFirst(Record.toEntries(workflow), ([, { class_type: name }]) => name === "SaveImage")
  const shown = Option.toArray(Option.map(Option.all([saver, made]), ([[node], href]) => ({ node, href, ...picture })))
  const pictured = WorkflowView.withPictures(
    view,
    Record.fromEntries(
      Array.map(shown, ({ node }) => [node, { mime: "image/webp" as const, data: "", ...picture }] as const)
    )
  )
  const placed = yield* WorkflowImage.place(pictured, { ...framed, layout: Layout.tidy, size: room })
  const { doc } = yield* open({ editor, workflow, specs, shown, placements: { "": placementOf(placed) } })
  const [level] = doc.levels
  const graph: Graph = { level, lines: linksIn(source, workflow) }
  return graph
})
