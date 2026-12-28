import { Array, Effect, Record } from "effect"
import { FakeComfy } from "./fake.ts"

/** Every workflow the fake ComfyUI queued, oldest first. */
export const queuedWorkflows = Effect.flatMap(FakeComfy.Fake, (fake) => fake.submittedWorkflows)

/** The inputs of node `id` in the last workflow queued. */
export const lastQueuedInputs = Effect.fnUntraced(function* (id: string) {
  const workflow = yield* Effect.fromOption(Array.last(yield* queuedWorkflows))
  return (yield* Effect.fromOption(Record.get(workflow, id))).inputs
})
