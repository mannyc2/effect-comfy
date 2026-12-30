/** Questions that a pool asks each of its ComfyUIs, and the one answer it makes of theirs. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Record, Schema, Stream, String } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { PoolError, PoolRouting, PoolSchema } from "../../src/pool/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { answers, down, only, type Router, up } from "../network.ts"
import { gpu0, gpu1, gpu2, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"
import { queuedOn } from "../uploads.ts"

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

const replaces = (newClass: string, ...inputs: ReadonlyArray<string>) => ({
  new_node_id: newClass,
  input_mapping: Array.map(inputs, (input) => ({ new_id: input, old_id: input }))
})

const replaced = (all: ComfySchema.NodeReplacements) =>
  Record.map(all, (into) => Array.map(into, ({ inputs, newClass }) => `${newClass} ${inputs.length}`))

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
      // The few that are asked for are the first of them all, not of one backend.
      const { nodes, total } = yield* pool("SearchNodes", { query: "image", limit: 2 })
      assert.deepStrictEqual([total, Array.map(nodes, ({ name }) => name)], [names.length, Array.take(names, 2)])
    })
  )

  test.effect("is what each replaces its node classes with, every new class once", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([
        { fake: { nodeReplacements: { Batch: [replaces("BatchImages", "a", "b")], Old: [replaces("New")] } } },
        { fake: { nodeReplacements: { Batch: [replaces("BatchImages", "a"), replaces("Fancy", "a")] } } }
      ])
      const replacements = pool("GetNodeReplacements")
      assert.deepStrictEqual(replaced(yield* replacements), { Batch: ["BatchImages 2", "Fancy 1"], Old: ["New 0"] })
      const second = PoolRouting.withBackend(replacements, gpu1)
      assert.deepStrictEqual(replaced(yield* second), { Batch: ["BatchImages 1", "Fancy 1"] })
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

const crash = answers("Server got itself in trouble", 500)

/** Two backends, of which the first is reached by `http`, and is out of use after a single failure. */
const withFirst = Effect.fnUntraced(function* (http: Router) {
  const opened = yield* openPool([{}, {}], {
    circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1), openDuration: "60 seconds" },
    order: [gpu0, gpu1]
  })
  yield* opened.reach(gpu0, { ...up, http })
  return opened
})

layer(Platform)("What a pool's backends have, when one lacks something or can't say what it has", (test) => {
  // ComfyUI answers 500 for a class whose definition fails, and leaves it out of the list of all classes.
  test.effect("is a class that works on another, which a template then runs on", () =>
    Effect.gen(function* () {
      const opened = yield* withFirst(({ path }) =>
        path === "/api/object_info"
          ? answers(Record.remove(Samples.objectInfo, "KSampler"))
          : only("/api/object_info/KSampler", crash)({ method: "GET", path })
      )
      const definition = opened.pool("GetObjectInfo", { nodeClass: "KSampler" })
      assert.deepStrictEqual(Record.keys(yield* definition), ["KSampler"])
      assert.deepStrictEqual(yield* PoolRouting.withBackend(definition, gpu0), {})
      const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2img })
      yield* Stream.runDrain(opened.pool("RunTemplate", { source }))
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
      yield* PoolRouting.withBackend(opened.pool("GetSystemStats"), gpu0)
    })
  )

  test.effect("is a class that a template then runs on another with, when the first can't say what replaced it", () =>
    Effect.gen(function* () {
      const opened = yield* withFirst(({ path }) =>
        String.startsWith(path, "/api/object_info")
          ? answers(path === "/api/object_info" ? Record.remove(Samples.objectInfo, "KSampler") : {})
          : only("/api/node_replacements", crash)({ method: "GET", path })
      )
      const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.txt2imgEditor })
      yield* Stream.runDrain(opened.pool("RunTemplate", { source }))
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
    })
  )

  test.effect("is a class of one that takes no work, but of none without the tag that is asked for", () =>
    Effect.gen(function* () {
      const objectInfo = Record.remove(Samples.objectInfo, "KSampler")
      const big = { fake: { objectInfo }, tags: [PoolSchema.BackendTag.make("big")] }
      const { backends, pool } = yield* openPool([big, big, {}])
      yield* backends.drain(gpu2)
      const definition = pool("GetObjectInfo", { nodeClass: "KSampler" })
      assert.deepStrictEqual(Record.keys(yield* definition), ["KSampler"])
      assert.deepStrictEqual(yield* PoolRouting.withTags(definition, ["big"]), {})
    })
  )

  test.effect("are the models of the others, when its folder can't be read", () =>
    Effect.gen(function* () {
      const { pool } = yield* withFirst(only("/api/models/checkpoints", crash))
      const list = pool("ListModels", { folder: "checkpoints" })
      assert.include(yield* list, "v1-5-pruned-emaonly.safetensors")
      const failed = yield* Effect.flip(PoolRouting.withBackend(list, gpu0))
      assert.instanceOf(failed, ComfyError.ComfyRequestError)
      assert.strictEqual(failed.status, 500)
      yield* PoolRouting.withBackend(pool("GetSystemStats"), gpu0)
    })
  )

  test.effect.each<readonly [state: string, id: PoolSchema.BackendId, isOpen: boolean]>([
    ["the first, which is down,", gpu0, false],
    ["the second, which is down,", gpu1, false],
    ["the first, whose circuit is open,", gpu0, true],
    ["the second, whose circuit is open,", gpu1, true]
  ])("are not said to lack a class that %s may have", ([, id, isOpen]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], {
        circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(3), openDuration: "60 seconds" },
        order: [gpu0, gpu1]
      })
      yield* opened.reach(id, down)
      yield* Effect.when(
        Effect.repeat(Effect.flip(opened.inCircuit(id, Effect.fail("down"))), { times: 2 }),
        Effect.succeed(isOpen)
      )
      const failed = yield* Effect.flip(opened.pool("GetObjectInfo", { nodeClass: "Rare" }))
      assert.strictEqual(Schema.is(PoolError.NoAvailableBackend)(failed), isOpen)
    })
  )
})
