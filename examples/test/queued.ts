import { Array, Effect, Record, Ref, Schema } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import { FakeComfy } from "./fake.ts"

// What `POST /prompt` carries: the workflow, each node read as an `ApiNode`.
const PromptBody = Schema.Struct({ prompt: Schema.Record(Schema.String, ApiWorkflow.ApiNode) })

/** Every workflow the fake ComfyUI was asked to queue, oldest first. */
export const queuedWorkflows = Effect.gen(function* () {
  const posts = yield* Ref.get((yield* FakeComfy.Fake).posts)
  const bodies = Array.map(
    Array.filter(posts, (post) => post.path === "/prompt"),
    (post) => post.body
  )
  return yield* Effect.forEach(bodies, (body) =>
    Effect.map(Schema.decodeUnknownEffect(PromptBody)(body), (decoded) => decoded.prompt)
  )
})

/** The inputs of node `id` in the last workflow queued. */
export const lastQueuedInputs = Effect.fnUntraced(function* (id: string) {
  const workflow = yield* Effect.fromOption(Array.last(yield* queuedWorkflows))
  return (yield* Effect.fromOption(Record.get(workflow, id))).inputs
})
