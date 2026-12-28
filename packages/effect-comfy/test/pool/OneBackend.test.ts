/** Calls that are for one ComfyUI: a pool of several must be told which, and a pool of one has it. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Equal, Formatter, Queue, Record, Stream } from "effect"
import { ComfySchema } from "../../src/index.ts"
import { PoolError, PoolRouting, type PoolSchema } from "../../src/pool/index.ts"
import { gpu0, gpu1, gpu2, openPool, Platform } from "../pools.ts"
import { inBackground } from "../runs.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

const calls = {
  ClearQueue: ({ pool }: Pool) => pool("ClearQueue"),
  ClearHistory: ({ pool }: Pool) => pool("ClearHistory"),
  FreeMemory: ({ pool }: Pool) => pool("FreeMemory", {}),
  Interrupt: ({ pool }: Pool) => pool("Interrupt", { any: true }),
  GetSystemStats: ({ pool }: Pool) => pool("GetSystemStats"),
  GetFeatures: ({ pool }: Pool) => pool("GetFeatures"),
  SubscribeLogs: ({ fakes, pool }: Pool) =>
    Effect.andThen(
      Effect.forEach(fakes, (fake) => fake.log("a line\n")),
      Stream.runHead(pool("SubscribeLogs", { backlog: true }))
    ),
  ListWorkflows: ({ pool }: Pool) => pool("ListWorkflows"),
  // Several backends' jobs can't be paged through.
  ListJobs: ({ pool }: Pool) => pool("ListJobs", { offset: 1 })
}

/** Has this backend keep a workflow of this name for its user, without a word to the pool. */
const save = ({ on }: Pool, id: PoolSchema.BackendId, path: string) =>
  on(id, ({ SaveWorkflow }) =>
    SaveWorkflow({ path: ComfySchema.WorkflowPath.make(path), workflow: { nodes: [], links: [] } })
  )

/** Why the pool refuses this call, which both `gpu0` and `gpu1` could take. */
const whichOf = (procedure: string) => new PoolError.BackendRequired({ procedure, availableBackends: [gpu0, gpu1] })

layer(Platform)("A pool of ComfyUIs", (test) => {
  test.effect.each(Record.keys(calls))("does %s only where it is told to, or on the only one it has", (name) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const refused = yield* Effect.flip(calls[name](opened))
      assert.isTrue(Equal.equals(refused, whichOf(name)), Formatter.format(refused))
      yield* opened.dynamic.deregister(gpu0)
      yield* calls[name](opened)
    })
  )

  test.effect("does what is for one of them only where the tags are that a call asks for", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{ tags: ["big"] }, { tags: ["big", "video"] }, {}])
      const clear = (...tags: ReadonlyArray<string>) => PoolRouting.withTags(opened.pool("ClearQueue"), tags)
      const cleared = Effect.forEach(opened.fakes, (fake) =>
        Effect.map(fake.posted("/queue"), (all) => Array.length(all))
      )
      yield* clear("big", "video")
      assert.deepStrictEqual(yield* cleared, [0, 1, 0])
      assert.deepStrictEqual(yield* Effect.flip(clear("big")), whichOf("ClearQueue"))
      yield* opened.dynamic.deregister(gpu1)
      yield* opened.dynamic.deregister(gpu2)
      const none = yield* Effect.flip(clear("video"))
      assert.strictEqual(none.message, "No eligible ComfyUI backend carries all required tags: video")
      assert.deepStrictEqual(yield* cleared, [0, 1, 0])
      yield* clear("big")
      assert.deepStrictEqual(yield* cleared, [1, 1, 0])
    })
  )

  test.effect("does not go on with a list where the tags are, as the first page is of all of them", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([{ tags: ["big"] }, {}])
      const errors = yield* Effect.all([
        Effect.flip(PoolRouting.withTags(pool("ListJobs", { offset: 1 }), ["big"])),
        Effect.flip(PoolRouting.withTags(pool("ListAssets", { offset: 1 }), ["big"]))
      ])
      assert.deepStrictEqual(errors, [whichOf("ListJobs"), whichOf("ListAssets")])
    })
  )

  test.effect("tells the features and follows the log of the one that it is told to", () =>
    Effect.gen(function* () {
      const { fakes, pool } = yield* openPool([{}, { fake: { features: { max_upload_size: 1024 } } }])
      const [first, second] = fakes
      assert(first !== undefined && second !== undefined)
      assert.deepStrictEqual(yield* PoolRouting.withBackend(pool("GetFeatures"), gpu1), { max_upload_size: 1024 })
      yield* second.log("before\n")
      const log = yield* inBackground(PoolRouting.withBackend(pool("SubscribeLogs", { backlog: true }), gpu1))
      assert.strictEqual((yield* Queue.take(log)).text, "before\n")
      yield* Stream.runHead(Stream.filter(second.logSubscribers, (ids) => ids.length === 1))
      yield* first.log("elsewhere\n")
      yield* second.log("after\n")
      assert.strictEqual((yield* Queue.take(log)).text, "after\n")
    })
  )

  test.effect.each([
    ["of the one named for them", { userdataBackend: gpu1 }, "b.json"],
    ["of any, when they are said to share them", { userdataBackend: "shared", order: [gpu0] }, "a.json"],
    ["of any, when they share their disk", { storage: "shared", order: [gpu1] }, "b.json"]
  ] as const)("lists the saved workflows %s", ([, setup, listed]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], setup)
      yield* save(opened, gpu0, "a.json")
      yield* save(opened, gpu1, "b.json")
      const found = Array.map(yield* opened.pool("ListWorkflows"), ({ path }): string => path)
      assert.deepStrictEqual(Array.intersection(["a.json", "b.json"], found), [listed])
    })
  )
})
