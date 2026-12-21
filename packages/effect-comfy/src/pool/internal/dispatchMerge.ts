/**
 * Pure merging, ordering, deduplication, and routing-request helpers used by
 * `dispatch.ts` and `effect-comfy/host`'s `clusterHandlers.ts`.
 */
import { Array, HashMap, HashSet, Option, Order, Predicate, Record, String } from "effect"
import {
  GalleryEntry,
  type JobEntry,
  type JobSortBy,
  type NodeReplacement,
  type NodeReplacements,
  type NodeSummary,
  type PromptId,
  type Queue,
  type SortOrder
} from "../../ComfySchema.ts"
import type { ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import type { RoutingRequest } from "../ComfyRouter.ts"
import type { RoutingMetadata } from "../PoolRouting.ts"
import type { BackendId } from "../PoolSchema.ts"
import { extractNodeClasses } from "./affinity.ts"
import { isCircuitRejection } from "./circuit.ts"

/** True when a write failed definitely before queueing on ComfyUI. */
export const isPreQueueFailure = (error: unknown): boolean =>
  isCircuitRejection(error) ||
  Predicate.isTagged(error, "NoAvailableBackend") ||
  Predicate.isTagged(error, "UnknownBackend") ||
  Predicate.isTagged(error, "UploadNotCopied") ||
  Predicate.isTagged(error, "PromptValidationError") ||
  Predicate.isTagged(error, "TemplateInvalid") ||
  Predicate.isTagged(error, "ConversionFailed") ||
  Predicate.isTagged(error, "WorkflowNotFound")

const galleryKey = (entry: GalleryEntry): string =>
  GalleryEntry.match(entry, {
    Builtin: ({ name }) => `b\0${name}`,
    Custom: ({ module, name }) => `c\0${module}\0${name}`
  })

const byGalleryKey: Order.Order<GalleryEntry> = Order.mapInput(String.Order, (entry) => galleryKey(entry))

export const dedupeGallery = (entries: ReadonlyArray<GalleryEntry>): ReadonlyArray<GalleryEntry> => {
  let seen = HashMap.empty<string, GalleryEntry>()
  for (const entry of entries) {
    const key = galleryKey(entry)
    if (!HashMap.has(seen, key)) {
      seen = HashMap.set(seen, key, entry)
    }
  }
  return Array.sort(Array.fromIterable(HashMap.values(seen)), byGalleryKey)
}

export const byNodeSummaryName: Order.Order<NodeSummary> = Order.mapInput(String.Order, (node) => node.name)

// As ComfyUI sorts: a job that has not both started and ended takes 0, and
// one with no creation time was created at 0.
const jobDuration = (job: JobEntry): number =>
  job.executionStartTime !== undefined && job.executionEndTime !== undefined
    ? job.executionEndTime - job.executionStartTime
    : 0

/** The order `GET /api/jobs` sorts by, with the job id breaking ties across backends. */
export const orderJobs = (sortBy: JobSortBy | undefined, sortOrder: SortOrder | undefined): Order.Order<JobEntry> => {
  const asc: Order.Order<JobEntry> = Order.combine(
    sortBy === "execution_duration"
      ? Order.mapInput(Order.Number, (job: JobEntry) => jobDuration(job))
      : Order.mapInput(Order.Number, (job: JobEntry) => job.createTime ?? 0),
    Order.mapInput(String.Order, (job) => job.id)
  )
  return sortOrder === "asc" ? asc : Order.flip(asc)
}

export const dedupeByKey = <A>(items: ReadonlyArray<A>, keyOf: (item: A) => string): ReadonlyArray<A> => {
  let seen = HashSet.empty<string>()
  const out: Array<A> = []
  for (const item of items) {
    const key = keyOf(item)
    if (!HashSet.has(seen, key)) {
      seen = HashSet.add(seen, key)
      out.push(item)
    }
  }
  return out
}

const byBackendIdEntry: Order.Order<readonly [BackendId, Queue]> = Order.mapInput(String.Order, ([id]) => id)

export const mergeQueues = (queues: ReadonlyArray<Queue>): Queue => ({
  running: Array.flatMap(queues, (queue) => queue.running),
  pending: Array.flatMap(queues, (queue) => queue.pending)
})

export const mergeQueueMap = (map: HashMap.HashMap<BackendId, Queue>): Queue =>
  mergeQueues(Array.map(Array.sort(Array.fromIterable(HashMap.entries(map)), byBackendIdEntry), ([, queue]) => queue))

/**
 * Merges history from multiple backends without starving earlier backends when
 * `maxItems` is set: round-robins from the tail (newest) of each backend and
 * reverses back to oldest-first order.
 */
export const mergeHistoryFair = <T>(
  perBackend: ReadonlyArray<ReadonlyArray<T>>,
  promptIdOf: (item: T) => PromptId,
  maxItems?: number
): ReadonlyArray<T> => {
  let seen = HashSet.empty<PromptId>()
  if (maxItems === undefined) {
    const ordered: Array<T> = []
    for (const entries of perBackend) {
      for (const entry of entries) {
        const pid = promptIdOf(entry)
        if (!HashSet.has(seen, pid)) {
          seen = HashSet.add(seen, pid)
          ordered.push(entry)
        }
      }
    }
    return ordered
  }
  if (maxItems <= 0) {
    return []
  }
  const buckets = Array.map(perBackend, (entries) => ({ entries, cursor: entries.length - 1 }))
  const picked: Array<T> = []
  let progressed = true
  while (picked.length < maxItems && progressed) {
    progressed = false
    for (const bucket of buckets) {
      while (bucket.cursor >= 0) {
        const entry = Array.get(bucket.entries, bucket.cursor)
        bucket.cursor -= 1
        if (Option.isSome(entry)) {
          const pid = promptIdOf(entry.value)
          if (!HashSet.has(seen, pid)) {
            seen = HashSet.add(seen, pid)
            picked.push(entry.value)
            progressed = true
            break
          }
        }
      }
      if (picked.length >= maxItems) {
        break
      }
    }
  }
  return Array.reverse(picked)
}

// `x-comfy-affinity` wins over `derivedAffinity`, a key the pool worked out
// from the request itself (a template's model loaders).
export const routingRequestOf = (
  procedure: string,
  kind: "read" | "write",
  ctx: RoutingMetadata,
  workflow?: ApiWorkflow,
  derivedAffinity?: string
): RoutingRequest => {
  const affinityKey = Option.getOrElse(ctx.affinityKey, () => derivedAffinity)
  return {
    procedure,
    kind,
    ...(workflow === undefined ? {} : { workflow, requiredNodeClasses: extractNodeClasses(workflow) }),
    ...(affinityKey === undefined ? {} : { affinityKey }),
    ...(Array.isReadonlyArrayNonEmpty(ctx.tags) ? { requiredTags: ctx.tags } : {})
  }
}

/**
 * The node replacements of several backends as one answer: every old class any
 * of them replaces, with each new class once, in the order the pool lists
 * the backends. ComfyUI's own registry keeps the first replacement registered for
 * an old and new class, and applies the first one listed.
 */
export const mergeNodeReplacements = (perBackend: ReadonlyArray<NodeReplacements>): NodeReplacements =>
  Array.reduce(perBackend, Record.empty<string, ReadonlyArray<NodeReplacement>>(), (merged, replacements) =>
    Record.union(merged, replacements, (kept, more) =>
      dedupeByKey(Array.appendAll(kept, more), (replacement) => replacement.newClass)
    )
  )
