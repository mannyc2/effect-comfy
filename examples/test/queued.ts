import { Array, Effect, Record, Schema } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import { FakeComfy } from "./fake.ts"

// A workflow with each node read as an `ApiNode`, so a test can look at its inputs.
const Nodes = Schema.Record(Schema.String, ApiWorkflow.ApiNode)

/** Every workflow the fake ComfyUI queued, oldest first. */
export const queuedWorkflows = Effect.gen(function* () {
  const fake = yield* FakeComfy.Fake
  return yield* Effect.forEach(yield* fake.submittedWorkflows, (workflow) =>
    Schema.decodeUnknownEffect(Nodes)(workflow)
  )
})

/** The inputs of node `id` in the last workflow queued. */
export const lastQueuedInputs = Effect.fnUntraced(function* (id: string) {
  const workflow = yield* Effect.fromOption(Array.last(yield* queuedWorkflows))
  return (yield* Effect.fromOption(Record.get(workflow, id))).inputs
})
