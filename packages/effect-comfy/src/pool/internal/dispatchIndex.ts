/**
 * What the pool learns of its prompts and files from what a backend answers:
 * the reads whose answers it takes note of, and the events of a run.
 */
import { Array, DateTime, Effect } from "effect"
import type { Rpc } from "effect/rpc"
import type * as ComfyRpcs from "../../ComfyRpcs.ts"
import { type PromptId, RunEvent } from "../../ComfySchema.ts"
import type { BackendHandle, ComfyBackends } from "../ComfyBackends.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { internalsOf } from "./backendInternals.ts"
import { recordFiles, recordOutputs } from "./scatter.ts"

export const makeIndexer = (backends: ComfyBackends["Service"], directory: PromptDirectory["Service"]) => {
  const recordPrompts = Effect.fnUntraced(function* (backendId: BackendId, promptIds: ReadonlyArray<PromptId>) {
    const recordedAt = yield* DateTime.now
    yield* Effect.forEach(
      promptIds,
      (promptId) => directory.set(promptId, { backendId, uncertain: false, recordedAt }),
      { discard: true }
    )
  })

  const readQueue = Effect.fnUntraced(function* ({ id, procedures }: BackendHandle) {
    const queue = yield* procedures.GetQueue(undefined)
    yield* internalsOf(backends).reportQueue(id, queue.running.length, queue.pending.length)
    yield* recordPrompts(
      id,
      Array.map([...queue.running, ...queue.pending], ({ promptId }) => promptId)
    )
    return queue
  })

  const readHistory = Effect.fnUntraced(function* (
    { id, procedures }: BackendHandle,
    asked: Rpc.Payload<typeof ComfyRpcs.GetHistory>
  ) {
    const entries = yield* procedures.GetHistory(asked)
    yield* recordPrompts(
      id,
      Array.map(entries, ({ promptId }) => promptId)
    )
    yield* recordOutputs(directory, id, entries)
    return entries
  })

  const readJobs = Effect.fnUntraced(function* (
    { id, procedures }: BackendHandle,
    asked: Rpc.Payload<typeof ComfyRpcs.ListJobs>
  ) {
    const page = yield* procedures.ListJobs(asked)
    yield* recordPrompts(
      id,
      Array.map(page.jobs, (job) => job.id)
    )
    return page
  })

  const readJob = Effect.fnUntraced(function* (
    { id, procedures }: BackendHandle,
    asked: Rpc.Payload<typeof ComfyRpcs.GetJob>
  ) {
    const job = yield* procedures.GetJob(asked)
    yield* recordPrompts(id, [job.id])
    yield* recordFiles(directory, id, job.outputs ?? {})
    return job
  })

  const recordRunEvent = (
    backendId: BackendId,
    event: RunEvent,
    preserveExistingOwner = false
  ): Effect.Effect<void> => {
    const recordOwner = (promptId: PromptId) =>
      preserveExistingOwner ? Effect.void : directory.set(promptId, { backendId, uncertain: false })
    if (RunEvent.guards.Queued(event)) {
      return recordOwner(event.promptId)
    }
    if (RunEvent.guards.Executed(event)) {
      return recordFiles(directory, backendId, { [event.nodeId]: event.output })
    }
    return RunEvent.guards.Succeeded(event)
      ? Effect.andThen(recordOwner(event.promptId), recordFiles(directory, backendId, event.outputs))
      : Effect.void
  }

  return { readHistory, readJob, readJobs, readQueue, recordRunEvent }
}
