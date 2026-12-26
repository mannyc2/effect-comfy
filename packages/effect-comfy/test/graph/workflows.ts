/** The workflow and the class that the tests of `Graph` share, and what they read of a workflow. */
import { Array, Record, Result, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { ApiWorkflow } from "../../src/workflow/index.ts"

export type Workflow = Readonly<Record<string, ApiWorkflow.ApiNode>>

/** A text-to-image workflow that someone saved. Its nodes have the ids 3 to 9. */
export const saved = Result.getOrThrow(Schema.decodeUnknownResult(ApiWorkflow.Nodes)(Samples.txt2img))

/** A class that goes between a model and what reads it. */
export const LoraLoader = Graph.node("LoraLoaderModelOnly", {
  inputs: { model: Graph.link("MODEL"), lora_name: Graph.file(), strength_model: Graph.float({ default: 1 }) },
  outputs: [["MODEL", "MODEL"]]
})

/** What each node is sent, in the workflow's order. */
export const inputsOf = (workflow: Workflow) => Array.map(Record.values(workflow), ({ inputs }) => inputs)

/** What a called node is sent, in a workflow of it and the nodes it reads. */
export const sent = (node: Graph.Called) => {
  const { ids, workflow } = Graph.compile({ node })
  return workflow[ids.node]?.inputs
}
