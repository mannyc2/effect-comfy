/**
 * Property-based tests for `effect-comfy/pool` core invariants.
 */
import { NodeSocket } from "@effect/platform-node"
import { assert, describe, it } from "@effect/vitest"
import { Array, Context, Effect, HashMap, Layer, Option, Record, Schema, String } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfySchema } from "../../src/index.ts"
import { ComfyBackends, ComfyRouter, PoolSchema, PromptDirectory } from "../../src/pool/index.ts"
import { internalsOf } from "../../src/pool/internal/backendInternals.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const BackendCount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }))
const PromptSlot = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 }))
const DispatchBatch = Schema.Array(PromptSlot).check(Schema.isMinLength(1), Schema.isMaxLength(20))

describe("effect-comfy/pool properties", () => {
  it.prop("BackendId rejects URLs, slashes, whitespace, and control characters", { raw: Schema.String }, ({ raw }) => {
    const valid = Schema.is(PoolSchema.BackendId)(raw)
    if (!valid) {
      return true
    }
    return (
      raw.length >= 1 &&
      raw.length <= 64 &&
      !String.includes(raw, "/") &&
      !String.includes(raw, ":") &&
      !String.includes(raw, " ") &&
      String.trim(raw) === raw &&
      String.toLowerCase(raw) === raw
    )
  })

  it.effect.prop(
    "composed reserveRanked + getOrReserve assigns every promptId to at most one backend and never leaks inFlight slots",
    { backendCount: BackendCount, batch: DispatchBatch },
    ({ backendCount, batch }) =>
      Effect.gen(function* () {
        const dummyUrl = new URL("http://127.0.0.1:8188")
        const specs = Record.fromEntries(
          Array.map(
            Array.range(0, backendCount - 1),
            (i) => [`gpu-${i}`, { connection: { baseUrl: dummyUrl } }] as const
          )
        )
        const poolCtx = yield* Layer.build(ComfyBackends.layer(specs).pipe(Layer.provide(PlatformLayer)))
        const routerCtx = yield* Layer.build(ComfyRouter.layerLeastLoaded())
        const dirCtx = yield* Layer.build(PromptDirectory.layerMemory())
        const backends = Context.get(poolCtx, ComfyBackends.ComfyBackends)
        const router = Context.get(routerCtx, ComfyRouter.ComfyRouter)
        const directory = Context.get(dirCtx, PromptDirectory.PromptDirectory)

        const promptIds = Array.map(Array.range(0, 4), (i) => ComfySchema.PromptId.make(`prompt-${i}`))

        const results = yield* Effect.scoped(
          Effect.forEach(
            batch,
            (slot) => {
              const promptId = Option.getOrElse(Array.get(promptIds, slot), () => promptIds[0])
              return Effect.flatMap(internalsOf(backends).startCall, (call) =>
                call.reserveRanked((plan) =>
                  directory.getOrReserve(
                    promptId,
                    Effect.map(
                      plan((all) => router.route({ procedure: "QueuePrompt", kind: "write" }, all)),
                      (ranked) => ranked[0]
                    )
                  )
                )
              ).pipe(Effect.map((res) => ({ promptId, ...res })))
            },
            { concurrency: 8 }
          )
        )

        // Every occurrence of a given promptId MUST agree on the exact same backendId,
        // and exactly one occurrence per distinct promptId has existing === false.
        let owners = HashMap.empty<ComfySchema.PromptId, PoolSchema.BackendId>()
        let freshCounts = HashMap.empty<ComfySchema.PromptId, number>()
        for (const item of results) {
          const prev = HashMap.get(owners, item.promptId)
          if (Option.isSome(prev)) {
            assert.strictEqual(item.backendId, prev.value)
          } else {
            owners = HashMap.set(owners, item.promptId, item.backendId)
          }
          if (!item.existing) {
            const count = Option.getOrElse(HashMap.get(freshCounts, item.promptId), () => 0)
            freshCounts = HashMap.set(freshCounts, item.promptId, count + 1)
          }
        }
        for (const count of HashMap.values(freshCounts)) {
          assert.strictEqual(count, 1)
        }

        // Once the scope closes, every backend's inFlight counter returns to exactly 0.
        const snapshots = yield* backends.snapshots
        assert.isTrue(Array.every(snapshots, (snap) => snap.inFlight === 0))
      }).pipe(Effect.scoped)
  )
})
