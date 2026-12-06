import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Redacted, Schema, String } from "effect"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { RpcGuards } from "../../src/index.ts"
import { PoolError, PoolRouting, PoolSchema } from "../../src/pool/index.ts"

const token = Redacted.make("guard-secret")
const gpu0 = PoolSchema.BackendId.make("gpu-0")
const known = new Set<string>([gpu0])

const InspectResult = Schema.Struct({
  backendId: Schema.optional(PoolSchema.BackendId),
  tags: Schema.Array(Schema.String),
  affinityKey: Schema.optional(Schema.String),
  pinned: Schema.Boolean
})

class ProbeRpcs extends RpcGroup.make(Rpc.make("Inspect", { success: InspectResult }))
  .middleware(PoolRouting.Routing)
  .middleware(RpcGuards.RateLimit)
  .middleware(RpcGuards.BearerToken)
  .middleware(RpcGuards.HideDefects) {}

const ProbeHandlers = ProbeRpcs.toLayer({
  Inspect: () =>
    Effect.map(PoolRouting.RoutingContext, (ctx) => ({
      ...(Option.isSome(ctx.backendId) ? { backendId: ctx.backendId.value } : {}),
      tags: ctx.tags,
      ...(Option.isSome(ctx.affinityKey) ? { affinityKey: ctx.affinityKey.value } : {}),
      pinned: ctx.pinned
    }))
})

const authHeader = { authorization: `Bearer ${Redacted.value(token)}` }

layer(
  Layer.mergeAll(
    ProbeHandlers,
    PoolRouting.layerRouting({ hasBackend: (id) => Effect.succeed(known.has(id)) }),
    RpcGuards.layerRateLimitDisabled,
    RpcGuards.layerBearerToken(token),
    RpcGuards.layerHideDefects
  )
)("PoolRouting.Routing", (it) => {
  it.effect("parses valid backend, tags, and affinity headers into RoutingContext", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(ProbeRpcs, { flatten: true })
      const pooled = yield* client("Inspect", undefined, { headers: authHeader })
      assert.isUndefined(pooled.backendId)
      assert.deepStrictEqual(pooled.tags, [])
      assert.isUndefined(pooled.affinityKey)
      assert.isFalse(pooled.pinned)

      const targeted = yield* client("Inspect", undefined, {
        headers: {
          ...authHeader,
          [PoolRouting.backendHeader]: "gpu-0",
          [PoolRouting.tagsHeader]: " flux , 80gb, flux , ",
          [PoolRouting.affinityHeader]: " flux-dev.safetensors "
        }
      })
      assert.strictEqual(targeted.backendId, gpu0)
      assert.deepStrictEqual(targeted.tags, ["flux", "80gb"])
      assert.strictEqual(targeted.affinityKey, "flux-dev.safetensors")
      assert.isFalse(targeted.pinned)
    }).pipe(Effect.scoped)
  )

  it.effect("rejects invalid or unregistered x-comfy-backend with UnknownBackend and bounds echoed length", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(ProbeRpcs, { flatten: true })
      for (const raw of ["", "gpu-99", "../escape", "UPPER"]) {
        const err = yield* Effect.flip(
          client("Inspect", undefined, { headers: { ...authHeader, [PoolRouting.backendHeader]: raw } })
        )
        assert.instanceOf(err, PoolError.UnknownBackend)
        assert.strictEqual(err.backendId, raw)
      }
      const huge = String.repeat("x", 500)
      const bounded = yield* Effect.flip(
        client("Inspect", undefined, { headers: { ...authHeader, [PoolRouting.backendHeader]: huge } })
      )
      assert.instanceOf(bounded, PoolError.UnknownBackend)
      assert.isAtMost(bounded.backendId.length, 128)

      // Slicing at 128 UTF-16 code units never leaves a lone surrogate behind.
      const emojiPrefix = `${String.repeat("a", 127)}\u{1F680}tail`
      const wellFormedErr = yield* Effect.flip(
        client("Inspect", undefined, { headers: { ...authHeader, [PoolRouting.backendHeader]: emojiPrefix } })
      )
      assert.instanceOf(wellFormedErr, PoolError.UnknownBackend)
      assert.isTrue(String.isWellFormed(wellFormedErr.backendId))

      // Tags and affinity headers are bounded and well-formed too.
      const manyTags = Array.join(
        Array.map(Array.range(1, 50), (n) => `tag-${n}-${String.repeat("z", 100)}`),
        ","
      )
      const longAffinity = `${String.repeat("m", 255)}\u{1F680}rest`
      const boundedMeta = yield* client("Inspect", undefined, {
        headers: {
          ...authHeader,
          [PoolRouting.tagsHeader]: manyTags,
          [PoolRouting.affinityHeader]: longAffinity
        }
      })
      assert.strictEqual(boundedMeta.tags.length, 32)
      assert.isTrue(Array.every(boundedMeta.tags, (tag) => tag.length <= 64 && String.isWellFormed(tag)))
      assert.isDefined(boundedMeta.affinityKey)
      if (boundedMeta.affinityKey !== undefined) {
        assert.isAtMost(boundedMeta.affinityKey.length, 256)
        assert.isTrue(String.isWellFormed(boundedMeta.affinityKey))
      }
    }).pipe(Effect.scoped)
  )

  it.effect("checks BearerToken BEFORE Routing so unauthenticated callers cannot enumerate backends", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(ProbeRpcs, { flatten: true })
      const validBackendNoAuth = yield* Effect.flip(
        client("Inspect", undefined, { headers: { [PoolRouting.backendHeader]: "gpu-0" } })
      )
      const invalidBackendNoAuth = yield* Effect.flip(
        client("Inspect", undefined, { headers: { [PoolRouting.backendHeader]: "does-not-exist" } })
      )
      assert.instanceOf(validBackendNoAuth, RpcGuards.Unauthorized)
      assert.instanceOf(invalidBackendNoAuth, RpcGuards.Unauthorized)
    }).pipe(Effect.scoped)
  )
})

layer(
  Layer.mergeAll(
    ProbeHandlers,
    PoolRouting.layerRouting({
      hasBackend: (id) => Effect.succeed(known.has(id)),
      pinnedHeader: "x-comfy-internal-pin"
    }),
    RpcGuards.layerRateLimitDisabled,
    RpcGuards.layerBearerToken(token),
    RpcGuards.layerHideDefects
  )
)("PoolRouting.Routing (pinnedHeader)", (it) => {
  it.effect("ignores client x-comfy-backend and enforces the pinned backend", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(ProbeRpcs, { flatten: true })
      const result = yield* client("Inspect", undefined, {
        headers: {
          ...authHeader,
          "x-comfy-internal-pin": "gpu-0",
          [PoolRouting.backendHeader]: "gpu-99"
        }
      })
      assert.strictEqual(result.backendId, gpu0)
      assert.isTrue(result.pinned)
    }).pipe(Effect.scoped)
  )
})

layer(
  Layer.mergeAll(
    ProbeHandlers,
    PoolRouting.layerRouting({ hasBackend: (id) => Effect.succeed(known.has(id)) }),
    RpcGuards.layerRateLimit({ limit: 1, window: "1 minute", procedures: ["Inspect"] }),
    RpcGuards.layerBearerToken(token),
    RpcGuards.layerHideDefects
  )
)("RpcGuards.RateLimit (ordered outside Routing, inside BearerToken)", (it) => {
  it.effect("rejects unauthenticated callers first, then enforces RateLimit before backend lookup", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(ProbeRpcs, { flatten: true })
      const unauth = yield* Effect.flip(client("Inspect", undefined))
      assert.instanceOf(unauth, RpcGuards.Unauthorized)

      const first = yield* client("Inspect", undefined, { headers: authHeader })
      assert.isUndefined(first.backendId)

      const second = yield* Effect.flip(
        client("Inspect", undefined, { headers: { ...authHeader, [PoolRouting.backendHeader]: "does-not-exist" } })
      )
      assert.instanceOf(second, RpcGuards.RateLimited)
    }).pipe(Effect.scoped)
  )
})
