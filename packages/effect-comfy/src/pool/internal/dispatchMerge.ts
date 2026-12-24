/**
 * Pure merging, ordering, deduplication, and routing-request helpers used by
 * `dispatch.ts` and `effect-comfy/host`'s `clusterHandlers.ts`.
 */
import { Array, DateTime, HashMap, HashSet, Option, Order, Predicate, Record, String } from "effect"
import {
  type Asset,
  type AssetSortBy,
  type AssetsPage,
  type AssetTagsPage,
  GalleryEntry,
  type JobEntry,
  type JobSortBy,
  type NodeReplacement,
  type NodeReplacements,
  type NodeSummary,
  type PromptId,
  type Queue,
  type SortOrder,
  type TagCount,
  type TagSortBy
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

// What `GET /api/assets` sorts by. ComfyUI's SQLite puts a missing value first.
const assetOrders: Readonly<Record<AssetSortBy, Order.Order<Asset>>> = {
  name: Order.mapInput(String.Order, (asset) => asset.name),
  size: Order.mapInput(Order.Number, (asset) => asset.size ?? -1),
  created_at: Order.mapInput(DateTime.Order, (asset) => asset.createdAt),
  updated_at: Order.mapInput(DateTime.Order, (asset) => asset.updatedAt),
  last_access_time: Order.mapInput(Option.makeOrder(DateTime.Order), (asset) =>
    Option.fromUndefinedOr(asset.lastAccessTime)
  )
}

const byAssetId: Order.Order<Asset> = Order.mapInput(String.Order, (asset) => asset.id)

/**
 * The first page over several backends, from the first page of each, sorted as
 * `GET /api/assets` sorts, with the asset id breaking ties. No cursor: one
 * says where a listing of one backend goes on.
 */
export const mergeAssets = (
  pages: ReadonlyArray<AssetsPage>,
  asked: {
    readonly limit?: number | undefined
    readonly sortBy?: AssetSortBy | undefined
    readonly sortOrder?: SortOrder | undefined
  }
): AssetsPage => {
  const ascending = Order.combine(assetOrders[asked.sortBy ?? "created_at"], byAssetId)
  const sorted = Array.sort(
    dedupeByKey(
      Array.flatMap(pages, (page) => page.assets),
      (asset) => asset.id
    ),
    asked.sortOrder === "asc" ? ascending : Order.flip(ascending)
  )
  const assets = Array.take(sorted, asked.limit ?? 20)
  return {
    assets,
    total: Array.reduce(pages, 0, (sum, page) => sum + page.total),
    hasMore: assets.length < sorted.length || Array.some(pages, (page) => page.hasMore)
  }
}

const byTagName: Order.Order<TagCount> = Order.mapInput(String.Order, (tag) => tag.name)
const byTagUse: Order.Order<TagCount> = Order.combine(
  Order.flip(Order.mapInput(Order.Number, (tag: TagCount) => tag.count)),
  byTagName
)

/** A page over several backends, from every tag of each: a tag's count is the sum of theirs. */
export const mergeAssetTags = (
  all: ReadonlyArray<ReadonlyArray<TagCount>>,
  asked: {
    readonly limit?: number | undefined
    readonly offset?: number | undefined
    readonly sortBy?: TagSortBy | undefined
  }
): AssetTagsPage => {
  const counts = Array.reduce(Array.flatten(all), HashMap.empty<string, number>(), (sums, { count, name }) =>
    HashMap.set(sums, name, Option.getOrElse(HashMap.get(sums, name), () => 0) + count)
  )
  const sorted = Array.sort(
    Array.map(Array.fromIterable(HashMap.entries(counts)), ([name, count]) => ({ name, count })),
    asked.sortBy === "name_asc" ? byTagName : byTagUse
  )
  const end = (asked.offset ?? 0) + (asked.limit ?? 100)
  return {
    tags: Array.take(Array.drop(sorted, asked.offset ?? 0), asked.limit ?? 100),
    total: sorted.length,
    hasMore: end < sorted.length
  }
}

/**
 * Refined tag counts over several backends: sums each tag's count across all
 * backends, orders most used first (ties by name), and takes `limit` (100 by
 * default).
 */
export const mergeRefinedAssetTags = (
  all: ReadonlyArray<ReadonlyArray<TagCount>>,
  asked: { readonly limit?: number | undefined }
): ReadonlyArray<TagCount> => {
  const counts = Array.reduce(Array.flatten(all), HashMap.empty<string, number>(), (sums, { count, name }) =>
    HashMap.set(sums, name, Option.getOrElse(HashMap.get(sums, name), () => 0) + count)
  )
  const sorted = Array.sort(
    Array.map(Array.fromIterable(HashMap.entries(counts)), ([name, count]) => ({ name, count })),
    byTagUse
  )
  return Array.take(sorted, asked.limit ?? 100)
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
