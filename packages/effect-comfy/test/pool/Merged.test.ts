/** Questions that a pool asks each of its ComfyUIs, and the one answer it makes of theirs. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Record, Stream, String } from "effect"
import { ComfySchema } from "../../src/index.ts"
import { PoolRouting, type PoolSchema } from "../../src/pool/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

const idOf = (n: number) => ComfySchema.PromptId.make(`00000000-0000-4000-8000-00000000000${n}`)
const numberOf = (id: ComfySchema.PromptId) => Number(String.takeRight(id, 1))

/** Has each backend make the pictures of these prompts, one after the other, without a word to the pool. */
const make = ({ on }: Pool, prompts: ReadonlyArray<readonly [id: PoolSchema.BackendId, n: number]>) =>
  Effect.forEach(
    prompts,
    ([id, n]) => on(id, ({ Run }) => Stream.runDrain(Run({ workflow: workflow("KSampler"), promptId: idOf(n) }))),
    { discard: true }
  )

const historyOf = ({ pool }: Pool, maxItems?: number) =>
  Effect.map(pool("GetHistory", { maxItems }), (entries) => Array.map(entries, ({ promptId }) => numberOf(promptId)))

layer(Platform)("What a pool's backends did and have to do", (test) => {
  test.effect("is one history, of which the newest of each are the first", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* make(opened, [
        [gpu0, 1],
        [gpu0, 2],
        [gpu1, 3],
        [gpu1, 4]
      ])
      assert.sameMembers(yield* historyOf(opened), [1, 2, 3, 4])
      assert.sameMembers(yield* historyOf(opened, 2), [2, 4])
      yield* opened.pool("DeleteHistory", { promptIds: [idOf(2), idOf(3)] })
      assert.sameMembers(yield* historyOf(opened), [1, 4])
    })
  )

  test.effect("is one queue", () =>
    Effect.gen(function* () {
      const { on, pool } = yield* openPool([{}, {}])
      const queue = (id: PoolSchema.BackendId, classType: string, n: number) =>
        on(id, ({ QueuePrompt }) => QueuePrompt({ workflow: workflow(classType), promptId: idOf(n) }))
      yield* queue(gpu0, "Busy", 1)
      yield* queue(gpu0, "KSampler", 2)
      yield* queue(gpu1, "Busy", 3)
      const { pending, running } = yield* pool("GetQueue")
      assert.sameMembers(
        Array.map(running, ({ promptId }) => numberOf(promptId)),
        [1, 3]
      )
      assert.deepStrictEqual(
        Array.map(pending, ({ promptId }) => numberOf(promptId)),
        [2]
      )
    })
  )

  test.effect("is one list of jobs, in ComfyUI's order for a single backend's", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      // Each fake dates its prompts a second apart from the same start, so gpu-1's third is the newest.
      // The ids run the other way, so that the order by id, for two of one time, is never that by time.
      yield* make(opened, [
        [gpu0, 5],
        [gpu1, 4],
        [gpu0, 3],
        [gpu1, 2],
        [gpu1, 1]
      ])
      const listed = (asked: {
        readonly sortBy?: ComfySchema.JobSortBy
        readonly sortOrder?: ComfySchema.SortOrder
        readonly limit?: number
      }) => Effect.map(opened.pool("ListJobs", asked), ({ jobs }) => Array.map(jobs, ({ id }) => numberOf(id)))
      assert.deepStrictEqual(yield* listed({}), [1, 3, 2, 5, 4])
      assert.deepStrictEqual(yield* listed({ limit: 1 }), [1])
      assert.deepStrictEqual(yield* listed({ sortOrder: "asc" }), [4, 5, 2, 3, 1])
      assert.deepStrictEqual(yield* listed({ sortOrder: "asc", limit: 2 }), [4, 5])
      // The fake's prompts take no time, so that by duration only the ids decide.
      const sortBy = "execution_duration"
      assert.deepStrictEqual(yield* listed({ sortBy }), [5, 4, 3, 2, 1])
      assert.deepStrictEqual(yield* listed({ sortBy, sortOrder: "asc", limit: 3 }), [1, 2, 3])

      const { pagination } = yield* opened.pool("ListJobs", { limit: 1 })
      assert.deepStrictEqual(pagination, { offset: 0, limit: 1, total: 5, hasMore: true })
      const second = yield* opened.pool("ListJobs", { limit: 1, offset: 1 }).pipe(PoolRouting.withBackend(gpu1))
      assert.deepStrictEqual(
        Array.map(second.jobs, ({ id }) => numberOf(id)),
        [2]
      )
    })
  )
})

layer(Platform)("What a pool's backends have", (test) => {
  test.effect("is what any of them has, each thing once", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([
        {
          fake: {
            models: { checkpoints: ["both.safetensors", "on-0.safetensors"], embeddings: ["both.pt"] },
            objectInfo: Record.remove(Samples.objectInfo, "SaveImage")
          }
        },
        {
          fake: {
            models: {
              checkpoints: ["both.safetensors", "on-1.safetensors"],
              loras: [],
              embeddings: ["both.pt", "on-1.pt"]
            },
            objectInfo: Record.remove(Samples.objectInfo, "KSampler")
          }
        }
      ])
      assert.deepStrictEqual(yield* pool("ListModelFolders"), ["checkpoints", "embeddings", "loras"])
      assert.deepStrictEqual(yield* pool("ListModels", { folder: "checkpoints" }), [
        "both.safetensors",
        "on-0.safetensors",
        "on-1.safetensors"
      ])
      assert.deepStrictEqual(yield* pool("ListEmbeddings"), ["both", "on-1"])
      const found = yield* pool("SearchNodes", { query: "image" })
      const names = Array.map(found.nodes, ({ name }) => name)
      assert.include(names, "SaveImage")
      assert.deepStrictEqual(names, Array.dedupe(names))
      assert.strictEqual(found.total, names.length)
    })
  )

  test.effect("is one gallery of templates, which is searched as one", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([{}, {}])
      const gallery = yield* pool("ListTemplates")
      assert.lengthOf(gallery, 2)
      assert.deepStrictEqual(yield* pool("SearchTemplates", { query: "make an image" }), Array.take(gallery, 1))
      assert.deepStrictEqual(
        yield* pool("SearchTemplates", { query: "scale a photo" }).pipe(PoolRouting.withBackend(gpu1)),
        Array.drop(gallery, 1)
      )
    })
  )
})
