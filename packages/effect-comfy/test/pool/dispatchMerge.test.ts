import { assert, describe, it } from "@effect/vitest"
import { Array, DateTime } from "effect"
import { ComfySchema } from "../../src/index.ts"
import { mergeAssets, mergeAssetTags, mergeRefinedAssetTags, orderJobs } from "../../src/pool/internal/dispatchMerge.ts"

const idOf = (n: number) => ComfySchema.PromptId.make(`00000000-0000-4000-8000-00000000000${n}`)

const job = (
  n: number,
  times: { readonly created?: number; readonly started?: number; readonly ended?: number }
): ComfySchema.JobEntry => ({
  id: idOf(n),
  status: "completed",
  ...(times.created === undefined ? {} : { createTime: DateTime.makeUnsafe(times.created) }),
  ...(times.started === undefined ? {} : { executionStartTime: DateTime.makeUnsafe(times.started) }),
  ...(times.ended === undefined ? {} : { executionEndTime: DateTime.makeUnsafe(times.ended) })
})

// Ran 40 ms; ran 10 ms; never started, so 0; ran 95 ms, with no creation
// time, so created at 0; created with job 2 and ran as long, so the id decides.
const jobs = [
  job(1, { created: 1, started: 10, ended: 50 }),
  job(2, { created: 2, started: 10, ended: 20 }),
  job(3, { created: 3 }),
  job(4, { started: 5, ended: 100 }),
  job(5, { created: 2, started: 30, ended: 40 })
]

const sorted = (sortBy?: ComfySchema.JobSortBy, sortOrder?: ComfySchema.SortOrder) =>
  Array.map(Array.sort(jobs, orderJobs(sortBy, sortOrder)), (entry) => entry.id)

const ids = (...numbers: ReadonlyArray<number>) => Array.map(numbers, (n) => idOf(n))

describe("orderJobs", () => {
  it("sorts as ComfyUI's /api/jobs does, newest first by default, the id breaking ties", () => {
    assert.deepStrictEqual(sorted(), ids(3, 5, 2, 1, 4))
    assert.deepStrictEqual(sorted("created_at", "desc"), ids(3, 5, 2, 1, 4))
    assert.deepStrictEqual(sorted(undefined, "asc"), ids(4, 1, 2, 5, 3))
  })

  it("sorts by how long a job ran, 0 for one that did not both start and end", () => {
    assert.deepStrictEqual(sorted("execution_duration"), ids(4, 1, 5, 2, 3))
    assert.deepStrictEqual(sorted("execution_duration", "asc"), ids(3, 2, 5, 1, 4))
  })
})

const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1000)

const asset = (n: number, more: Partial<ComfySchema.Asset>): ComfySchema.Asset => ({
  id: ComfySchema.AssetId.make(`00000000-0000-4000-8000-00000000000${n}`),
  name: `asset ${n}`,
  isImmutable: false,
  tags: [],
  userMetadata: {},
  createdAt: at(1),
  updatedAt: at(1),
  ...more
})

// 1 and 4 are on one backend, 2 and 3 on the other, each listed newest first.
const first = asset(1, { createdAt: at(1), size: 30, name: "b", lastAccessTime: at(9) })
const second = asset(2, { createdAt: at(2), size: 10, name: "d" })
const third = asset(3, { createdAt: at(3), size: 20, name: "a", updatedAt: at(5) })
const fourth = asset(4, { createdAt: at(3), size: 20, name: "c", lastAccessTime: at(8) })
const pages: ReadonlyArray<ComfySchema.AssetsPage> = [
  { assets: [fourth, first], total: 2, hasMore: false },
  { assets: [third, second], total: 2, hasMore: false }
]

const merged = (asked: Parameters<typeof mergeAssets>[1]) =>
  Array.map(mergeAssets(pages, asked).assets, (entry) => entry.name)

describe("mergeAssets", () => {
  it("sorts by every field ComfyUI does, newest first by default, the id breaking ties", () => {
    assert.deepStrictEqual(merged({}), ["c", "a", "d", "b"])
    assert.deepStrictEqual(merged({ sortOrder: "asc" }), ["b", "d", "a", "c"])
    assert.deepStrictEqual(merged({ sortBy: "name", sortOrder: "asc" }), ["a", "b", "c", "d"])
    assert.deepStrictEqual(merged({ sortBy: "size" }), ["b", "c", "a", "d"])
    assert.deepStrictEqual(merged({ sortBy: "updated_at" }), ["a", "c", "d", "b"])
    // As SQLite sorts what has no value: last when descending, first when ascending.
    assert.deepStrictEqual(merged({ sortBy: "last_access_time" }), ["b", "c", "a", "d"])
    assert.deepStrictEqual(merged({ sortBy: "last_access_time", sortOrder: "asc" }), ["d", "a", "c", "b"])
  })

  it("keeps one page, counts every backend's assets, and gives no cursor", () => {
    assert.deepStrictEqual(mergeAssets(pages, { limit: 3 }), {
      assets: [fourth, third, second],
      total: 4,
      hasMore: true
    })
    const more = [{ assets: [first], total: 9, hasMore: true, nextCursor: "its own" }]
    assert.deepStrictEqual(mergeAssets(more, {}), { assets: [first], total: 9, hasMore: true })
    assert.deepStrictEqual(mergeAssets([], {}), { assets: [], total: 0, hasMore: false })
  })
})

describe("mergeAssetTags", () => {
  const tags = [
    [
      { name: "input", count: 2 },
      { name: "b", count: 1 }
    ],
    [
      { name: "input", count: 1 },
      { name: "a", count: 1 },
      { name: "unused", count: 0 }
    ]
  ]

  it("sums each tag, then sorts and pages", () => {
    assert.deepStrictEqual(mergeAssetTags(tags, {}), {
      tags: [
        { name: "input", count: 3 },
        { name: "a", count: 1 },
        { name: "b", count: 1 },
        { name: "unused", count: 0 }
      ],
      total: 4,
      hasMore: false
    })
    assert.deepStrictEqual(mergeAssetTags(tags, { sortBy: "name_asc", limit: 2, offset: 1 }), {
      tags: [
        { name: "b", count: 1 },
        { name: "input", count: 3 }
      ],
      total: 4,
      hasMore: true
    })
  })
})

describe("mergeRefinedAssetTags", () => {
  it("sums refined counts across backends, orders by count desc then name asc, and limits", () => {
    const perBackend = [
      [
        { name: "only-a", count: 3 },
        { name: "shared", count: 2 },
        { name: "tie-b", count: 1 }
      ],
      [
        { name: "only-b", count: 3 },
        { name: "shared", count: 2 },
        { name: "tie-a", count: 1 }
      ]
    ]
    assert.deepStrictEqual(mergeRefinedAssetTags(perBackend, { limit: 3 }), [
      { name: "shared", count: 4 },
      { name: "only-a", count: 3 },
      { name: "only-b", count: 3 }
    ])
    assert.deepStrictEqual(mergeRefinedAssetTags(perBackend, {}), [
      { name: "shared", count: 4 },
      { name: "only-a", count: 3 },
      { name: "only-b", count: 3 },
      { name: "tie-a", count: 1 },
      { name: "tie-b", count: 1 }
    ])
  })
})
