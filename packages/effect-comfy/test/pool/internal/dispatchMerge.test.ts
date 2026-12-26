/** The order and the page that a pool makes of its backends' answers, as ComfyUI does of its own. */
import { assert, describe, it } from "@effect/vitest"
import { Array, DateTime } from "effect"
import { ComfySchema } from "../../../src/index.ts"
import {
  mergeAssets,
  mergeAssetTags,
  mergeHistoryFair,
  mergeJobs,
  mergeNames,
  mergeNodeSummaries,
  mergeRefinedAssetTags
} from "../../../src/pool/internal/dispatchMerge.ts"

const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1000)
const ofId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

const job = (n: number, times: Partial<ComfySchema.JobEntry>): ComfySchema.JobEntry => ({
  id: ComfySchema.PromptId.make(ofId(n)),
  status: "completed",
  ...times
})

describe("the jobs of several backends", () => {
  const jobs = [
    job(1, { createTime: at(1), executionStartTime: at(10), executionEndTime: at(50) }),
    job(2, { createTime: at(2), executionStartTime: at(10), executionEndTime: at(20) }),
    // Not at its end, so it took no time yet.
    job(3, { createTime: at(3), executionStartTime: at(9) }),
    // As ComfyUI takes one that doesn't say when it was made: made at 0.
    job(4, { executionStartTime: at(5), executionEndTime: at(100) }),
    // Made when the second was, and took as long, so its id decides.
    job(5, { createTime: at(2), executionStartTime: at(30), executionEndTime: at(40) })
  ]

  it.each<readonly [sortBy: ComfySchema.JobSortBy | undefined, ComfySchema.SortOrder | undefined, Array<number>]>([
    [undefined, undefined, [3, 5, 2, 1, 4]],
    ["created_at", "desc", [3, 5, 2, 1, 4]],
    [undefined, "asc", [4, 1, 2, 5, 3]],
    ["execution_duration", undefined, [4, 1, 5, 2, 3]],
    ["execution_duration", "asc", [3, 2, 5, 1, 4]]
  ])("are sorted by %s, %s", (sortBy, sortOrder, order) => {
    const pages = Array.map(Array.chunksOf(jobs, 3), (some) => ({
      jobs: some,
      pagination: { offset: 0, total: some.length, hasMore: false }
    }))
    assert.deepStrictEqual(
      Array.map(mergeJobs(pages, { sortBy, sortOrder }).jobs, ({ id }): string => id),
      Array.map(order, (n) => ofId(n))
    )
  })

  it.each<readonly [what: string, limit: number | undefined, another: boolean, hasMore: boolean]>([
    ["all of them", undefined, false, false],
    ["no more than are asked for", 1, false, true],
    ["as many as there are", 2, false, false],
    ["what a backend gave, which has more", undefined, true, true]
  ])("are one page of %s, that says whether there are more", (_, limit, another, hasMore) => {
    const pages = Array.map([job(1, {}), job(2, {})], (only, n) => ({
      jobs: [only],
      pagination: { offset: 0, total: 3, hasMore: another && n === 1 }
    }))
    const { jobs: page, pagination } = mergeJobs(pages, { limit })
    assert.lengthOf(page, limit ?? 2)
    assert.deepStrictEqual(pagination, { offset: 0, total: 6, hasMore, ...(limit === undefined ? {} : { limit }) })
  })
})

const found = (...names: ReadonlyArray<string>): ComfySchema.NodeSearchResult => ({
  total: names.length,
  nodes: Array.map(names, (name) => ({
    name,
    displayName: name,
    category: "",
    inputs: [],
    outputs: [],
    outputNode: false,
    deprecated: false,
    experimental: false
  }))
})

describe("the names and classes of several backends", () => {
  it("are each there once, in order", () => {
    assert.deepStrictEqual(mergeNames([["b", "c"], ["a", "b"], []]), ["a", "b", "c"])
    const { nodes, total } = mergeNodeSummaries([found("b", "c"), found("a", "b")], { limit: 2 })
    assert.deepStrictEqual([total, Array.map(nodes, ({ name }) => name)], [3, ["a", "b"]])
  })

  it("are 50 classes at most, unless more are asked for", () => {
    const many = [found(...Array.makeBy(60, (n) => `class ${n}`))]
    assert.lengthOf(mergeNodeSummaries(many, {}).nodes, 50)
    assert.lengthOf(mergeNodeSummaries(many, { limit: 60 }).nodes, 60)
  })
})

const merged = (perBackend: ReadonlyArray<ReadonlyArray<string>>, maxItems?: number) =>
  mergeHistoryFair(perBackend, (id) => ComfySchema.PromptId.make(id), maxItems)

describe("the history of several backends", () => {
  const busy = ["a1", "a2", "a3", "a4"]

  it.each<readonly [what: string, ReadonlyArray<ReadonlyArray<string>>, number | undefined, Array<string>]>([
    ["is all they have, each oldest first", [busy, ["b1"]], undefined, ["a1", "a2", "a3", "a4", "b1"]],
    ["has the newest of each before the second newest of any", [busy, ["b1", "b2"]], 3, ["a3", "b2", "a4"]],
    ["goes on with those that have more", [busy, ["b1"]], 4, ["a2", "a3", "b1", "a4"]],
    ["has a prompt of two backends once", [["a1", "x"], ["x"]], undefined, ["a1", "x"]],
    ["has a prompt of two backends once among the newest", [["a1", "x"], ["x"]], 2, ["a1", "x"]],
    ["is nothing when nothing is asked for", [busy], 0, []]
  ])("%s", (_, perBackend, maxItems, expected) => {
    assert.deepStrictEqual(merged(perBackend, maxItems), expected)
  })
})

describe("the assets of several backends", () => {
  const asset = (n: number, more: Partial<ComfySchema.Asset>): ComfySchema.Asset => ({
    id: ComfySchema.AssetId.make(ofId(n)),
    name: `asset ${n}`,
    isImmutable: false,
    tags: [],
    userMetadata: {},
    createdAt: at(1),
    updatedAt: at(1),
    ...more
  })
  const b = asset(1, { name: "b", createdAt: at(1), size: 30, lastAccessedAt: at(9) })
  const d = asset(2, { name: "d", createdAt: at(2) })
  const a = asset(3, { name: "a", createdAt: at(3), size: 20, updatedAt: at(5) })
  const c = asset(4, { name: "c", createdAt: at(3), size: 20, lastAccessedAt: at(8) })
  const pages: ReadonlyArray<ComfySchema.AssetsPage> = [
    { assets: [c, b], total: 2, hasMore: false },
    { assets: [a, d], total: 2, hasMore: false }
  ]

  it.each<readonly [sortBy: ComfySchema.AssetSortBy | undefined, ComfySchema.SortOrder | undefined, names: string]>([
    [undefined, undefined, "c a d b"],
    [undefined, "asc", "b d a c"],
    ["name", "asc", "a b c d"],
    ["size", undefined, "b c a d"],
    ["updated_at", undefined, "a c d b"],
    // As SQLite sorts those without a value, as `d` is without a size: the last downwards, the first upwards.
    ["last_access_time", undefined, "b c a d"],
    ["last_access_time", "asc", "d a c b"]
  ])("are sorted by %s, %s", (sortBy, sortOrder, names) => {
    const { assets } = mergeAssets(pages, { sortBy, sortOrder })
    assert.strictEqual(
      Array.join(
        Array.map(assets, ({ name }) => name),
        " "
      ),
      names
    )
  })

  it("are one page that counts all of them, and that no other follows", () => {
    assert.deepStrictEqual(mergeAssets(pages, { limit: 3 }), { assets: [c, a, d], total: 4, hasMore: true })
    // Where a listing of one backend goes on says nothing of the others.
    const more = [{ assets: [b], total: 9, hasMore: true, nextCursor: "its own" }]
    assert.deepStrictEqual(mergeAssets(more, {}), { assets: [b], total: 9, hasMore: true })
    assert.deepStrictEqual(mergeAssets([], {}), { assets: [], total: 0, hasMore: false })
  })
})

const tag = (name: string, count: number) => ({ name, count })

describe("the tags of several backends", () => {
  const all = [
    [tag("input", 2), tag("b", 1)],
    [tag("input", 1), tag("a", 1), tag("unused", 0)]
  ]

  it("are counted together, and then sorted and cut to a page", () => {
    assert.deepStrictEqual(mergeAssetTags(all, {}), {
      tags: [tag("input", 3), tag("a", 1), tag("b", 1), tag("unused", 0)],
      total: 4,
      hasMore: false
    })
    assert.deepStrictEqual(mergeAssetTags(all, { sortBy: "name_asc", limit: 2, offset: 1 }), {
      tags: [tag("b", 1), tag("input", 3)],
      total: 4,
      hasMore: true
    })
    assert.deepStrictEqual(mergeAssetTags(all, { limit: 2, offset: 2 }), {
      tags: [tag("b", 1), tag("unused", 0)],
      total: 4,
      hasMore: false
    })
    assert.deepStrictEqual(mergeRefinedAssetTags(all, {}), [
      tag("input", 3),
      tag("a", 1),
      tag("b", 1),
      tag("unused", 0)
    ])
    assert.deepStrictEqual(mergeRefinedAssetTags(all, { limit: 2 }), [tag("input", 3), tag("a", 1)])
  })
})
