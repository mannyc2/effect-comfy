/** ComfyUI's prompt worker (main.py `prompt_worker`), which takes prompts off the queue. */
import { Array, Effect, HashSet, Option, Ref, Stream, SubscriptionRef } from "effect"
import * as Python from "./python.ts"
import { toJson } from "./answers.ts"
import { defaultOutcome } from "./defaultOutcome.ts"
import { runPrompt } from "./runPrompt.ts"
import { picks, scenarioNode } from "./scenarios.ts"
import { broadcastStatus } from "./sockets.ts"
import { type Job, type Prompts, type State } from "./state.ts"

// `PromptQueue.get`: the worker takes the least pending prompt, first in the
// heap, and runs it, unless it is a `Waits` prompt the test has not released.
// As the prompt starts, ComfyUI forgets any interrupt asked for before
// (`execute_async`).
const take = (state: State) =>
  SubscriptionRef.modifySome(state.prompts, (prompts): readonly [Option.Option<Job>, Option.Option<Prompts>] => {
    const held = Option.exists(
      Array.head(prompts.pending.items),
      (job) => !prompts.released && Option.isNone(job.played) && picks(job.prompt, "Waits")
    )
    return Option.match(held ? Option.none() : Python.pop(prompts.pending), {
      onNone: () => [Option.none(), Option.none()],
      onSome: ([job, pending]) => [
        Option.some(job),
        Option.some({ ...prompts, pending, running: [job], interrupted: false, lastNode: Option.none() })
      ]
    })
  })

// Runs a prompt that `onPrompt` left to the fake. One that succeeded before is
// cached whole, until `POST /free` asked for an empty cache.
const runDefault = Effect.fnUntraced(function* (state: State, job: Job) {
  if (yield* Ref.getAndSet(state.freed, false)) {
    yield* Ref.set(state.succeeded, HashSet.empty())
  }
  const key = toJson(job.prompt)
  const ranBefore = HashSet.has(yield* Ref.get(state.succeeded), key)
  if (yield* runPrompt(state, job, defaultOutcome(job, ranBefore), scenarioNode(job.prompt, "Busy"))) {
    yield* Ref.update(state.succeeded, (keys) => HashSet.add(keys, key))
  }
})

/** Runs the prompts of `state` one at a time, until the scope closes. */
export const startWorker = (state: State) =>
  // The worker tries to take a prompt each time the queue changes, so one
  // that is queued, deleted or released starts when the worker is free.
  // Changes while a prompt runs wait their turn, then find the queue as it is.
  Effect.forkScoped(
    Stream.runForEach(SubscriptionRef.changes(state.prompts), () =>
      Effect.flatMap(take(state), (taken) =>
        Option.match(taken, {
          onNone: () => Effect.void,
          // `get` tells every client the queue changed, as `put` did.
          onSome: (job) =>
            Effect.andThen(
              broadcastStatus(state),
              Option.match(job.played, {
                onNone: () => runDefault(state, job),
                onSome: (outcome) => runPrompt(state, job, outcome, Option.none())
              })
            )
        })
      )
    )
  )
