/**
 * A pool of which one ComfyUI is frozen: its machine still takes connections,
 * and nothing is ever answered. What the others say does not wait for it.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Fiber, Option, Predicate, Queue, Record, Stream, String } from "effect"
import { TestClock } from "effect/testing"
import { ComfySchema } from "../../src/index.ts"
import { HostSchema } from "../../src/host/index.ts"
import { PoolSchema } from "../../src/pool/index.ts"
import { passesAfter, up } from "../network.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"

type Pool = Effect.Success<ReturnType<typeof openPool>>

const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")
const id = ComfySchema.AssetId.make("00000000-0000-4000-8000-000000000002")
const hash = ComfySchema.AssetHash.make(`blake3:${String.repeat("0", 64)}`)
const nobodys: ComfySchema.ImageRef = { filename: "nobodys.png", subfolder: "", type: "output" }

const unreachable = "unreachable"

/** How a call ends, and what for when it fails. */
const endOf = <A, E extends { readonly name: string }>(call: Effect.Effect<A, E>) =>
  Effect.match(call, {
    onSuccess: () => "answered",
    onFailure: (error) =>
      Predicate.hasProperty(error, "reason") && Predicate.isTagged(error.reason, "ComfyUnreachable")
        ? unreachable
        : error.name
  })

/** Questions to which any answer is one, so those of the others are. */
const merged = {
  GetQueue: ({ pool }: Pool) => endOf(pool("GetQueue")),
  GetHistory: ({ pool }: Pool) => endOf(pool("GetHistory", {})),
  ListJobs: ({ pool }: Pool) => endOf(pool("ListJobs", {})),
  ListModels: ({ pool }: Pool) => endOf(pool("ListModels", { folder: "checkpoints" })),
  SearchNodes: ({ pool }: Pool) => endOf(pool("SearchNodes", { query: "sampler" })),
  ListAssetTags: ({ pool }: Pool) => endOf(pool("ListAssetTags", {})),
  GetClusterQueue: ({ control }: Pool) => endOf(control("GetClusterQueue"))
}

/** Questions for what the others don't have, and the frozen one may. */
const lookups = {
  GetJob: ({ pool }: Pool) => endOf(pool("GetJob", { promptId })),
  "GetHistory of a prompt": ({ pool }: Pool) => endOf(pool("GetHistory", { promptId })),
  CancelQueued: ({ pool }: Pool) => endOf(pool("CancelQueued", { promptIds: [promptId] })),
  LocatePrompt: ({ control }: Pool) => endOf(control("LocatePrompt", { promptId })),
  "GetObjectInfo of a class": ({ pool }: Pool) => endOf(pool("GetObjectInfo", { nodeClass: "Nobodys" })),
  GetModelMetadata: ({ pool }: Pool) =>
    endOf(pool("GetModelMetadata", { folder: "loras", filename: "nobodys.safetensors" })),
  GetAsset: ({ pool }: Pool) => endOf(pool("GetAsset", { id })),
  HasAssetHash: ({ pool }: Pool) => endOf(pool("HasAssetHash", { hash })),
  "GetImage of an output": ({ pool }: Pool) => endOf(pool("GetImage", nobodys))
}

/** Has `ask` wait for a frozen `gpu-0`, up to a moment before that counts as unreachable, and then past it. */
const waited = Effect.fnUntraced(function* <A, E>(ask: (pool: Pool) => Effect.Effect<A, E>) {
  const assets = { assets: true, assetHashing: true }
  const opened = yield* openPool(
    [{ fake: assets, connection: { checkAfter: "1 second", unreachableAfter: "2 seconds" } }, { fake: assets }],
    { storage: "local", order: [gpu1, gpu0] }
  )
  const asked = yield* Queue.unbounded<void>()
  yield* opened.reach(gpu0, { ...up, http: passesAfter(Effect.andThen(Queue.offer(asked, undefined), Effect.never)) })
  const call = yield* Effect.forkChild(ask(opened))
  yield* Queue.take(asked)
  yield* TestClock.adjust("1999 millis")
  assert.isUndefined(call.pollUnsafe())
  yield* TestClock.adjust("1 millis")
  return yield* Fiber.join(call)
})

layer(Platform)("A pool of which one ComfyUI is frozen", (test) => {
  test.effect.each(Record.keys(merged))("answers %s with what the others say", (call) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* waited(merged[call]), "answered")
    })
  )

  test.effect.each(Record.keys(lookups))("cannot say for sure on %s when no other has it", (call) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* waited(lookups[call]), unreachable)
    })
  )

  test.effect.each(["GetQueue", "CancelQueued"] as const)("asks every other for %s at once, however many", (call) =>
    Effect.gen(function* () {
      const ids = Array.makeBy(10, (n) => PoolSchema.BackendId.make(`gpu-${n}`))
      const opened = yield* openPool(Array.map(ids, () => ({})))
      const asked = yield* Queue.unbounded<PoolSchema.BackendId>()
      yield* Effect.forEach(ids, (each) =>
        opened.reach(each, {
          ...up,
          http: passesAfter(Effect.andThen(Queue.offer(asked, each), each === gpu0 ? Effect.never : Effect.void))
        })
      )
      yield* Effect.forkChild({ ...merged, ...lookups }[call](opened))
      // The clock stands still, so `gpu-0` never counts as unreachable.
      const all = yield* Stream.fromQueue(asked).pipe(
        Stream.scan(
          () => Array.empty<PoolSchema.BackendId>(),
          (before, each) => Array.union(before, [each])
        ),
        Stream.filter((before) => before.length === ids.length),
        Stream.runHead
      )
      assert.isTrue(Option.isSome(all))
    })
  )

  test.effect("says so of that one in GetClusterSystemStats", () =>
    Effect.gen(function* () {
      const stats: Record<string, HostSchema.BackendStatsResult> = yield* waited(({ control }) =>
        control("GetClusterSystemStats")
      )
      const said = Record.map(stats, (result) =>
        HostSchema.BackendStatsResult.match(result, { Ok: () => "answered", Unavailable: ({ message }) => message })
      )
      assert.deepStrictEqual(said, { "gpu-0": "Backend unreachable", "gpu-1": "answered" })
    })
  )
})
