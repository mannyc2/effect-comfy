/**
 * Directory and queue-depth indexing helpers recording observed prompt owners
 * and output artifacts during pooled dispatch.
 */
import { Array, DateTime, Effect } from "effect"
import { filesOf, type HistoryEntry, type JobDetail, type JobsPage, type Queue, RunEvent } from "../../ComfySchema.ts"
import type { ComfyBackends } from "../ComfyBackends.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { recordOutputs } from "./scatter.ts"
import { internalsOf } from "./backendInternals.ts"

export const makeIndexer = (backends: ComfyBackends["Service"], directory: PromptDirectory["Service"]) => {
  const indexQueue = Effect.fnUntraced(function* (id: BackendId, queue: Queue) {
    yield* internalsOf(backends).reportQueue(id, queue.running.length, queue.pending.length)
    const entries = [...queue.running, ...queue.pending]
    if (!Array.isReadonlyArrayNonEmpty(entries)) {
      return
    }
    const recordedAt = yield* DateTime.now
    yield* Effect.forEach(
      entries,
      (entry) => directory.set(entry.promptId, { backendId: id, uncertain: false, recordedAt }),
      { discard: true }
    )
  })

  const indexHistoryEntries = (
    id: BackendId,
    entries: ReadonlyArray<HistoryEntry>,
    recordedAt: DateTime.Utc
  ): Effect.Effect<void> =>
    Effect.andThen(
      Effect.forEach(
        entries,
        (entry) => directory.set(entry.promptId, { backendId: id, uncertain: false, recordedAt }),
        { discard: true }
      ),
      recordOutputs(directory, id, entries)
    )

  const indexJobPage = Effect.fnUntraced(function* (id: BackendId, page: JobsPage) {
    if (!Array.isReadonlyArrayNonEmpty(page.jobs)) {
      return
    }
    const recordedAt = yield* DateTime.now
    yield* Effect.forEach(page.jobs, (job) => directory.set(job.id, { backendId: id, uncertain: false, recordedAt }), {
      discard: true
    })
  })

  const indexJob = Effect.fnUntraced(function* (id: BackendId, detail: JobDetail) {
    const recordedAt = yield* DateTime.now
    yield* directory.set(detail.id, { backendId: id, uncertain: false, recordedAt })
    if (detail.outputs !== undefined) {
      yield* Effect.forEach(filesOf(detail.outputs), (ref) => directory.recordArtifact(ref, id), { discard: true })
    }
  })

  const recordRunEvent = (
    backendId: BackendId,
    event: RunEvent,
    preserveExistingOwner = false
  ): Effect.Effect<void> => {
    if (RunEvent.guards.Queued(event)) {
      return preserveExistingOwner ? Effect.void : directory.set(event.promptId, { backendId, uncertain: false })
    }
    if (RunEvent.guards.Executed(event)) {
      return Effect.forEach(
        filesOf({ [event.nodeId]: event.output }),
        (ref) => directory.recordArtifact(ref, backendId),
        { discard: true }
      )
    }
    if (RunEvent.guards.Succeeded(event)) {
      return Effect.andThen(
        preserveExistingOwner ? Effect.void : directory.set(event.promptId, { backendId, uncertain: false }),
        Effect.forEach(filesOf(event.outputs), (ref) => directory.recordArtifact(ref, backendId), { discard: true })
      )
    }
    return Effect.void
  }

  return { indexQueue, indexHistoryEntries, indexJobPage, indexJob, recordRunEvent }
}
