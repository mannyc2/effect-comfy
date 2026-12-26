import { assert, layer } from "@effect/vitest"
import { Cause, Effect, Exit, Formatter, Layer, Redacted } from "effect"
import { RateLimiter } from "effect/persistence"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { ComfyConnection, RpcGuards } from "../src/index.ts"
import { authorization, Env, guardedClient } from "./ComfyRpcEnv.ts"

layer(Env, { buildPerTest: true })("RpcGuards", (it) => {
  it.effect("the in-process client runs the bearer token check", () =>
    Effect.gen(function* () {
      const comfy = yield* guardedClient
      const denied = yield* comfy("GetSystemStats", undefined).pipe(Effect.flip)
      assert.instanceOf(denied, RpcGuards.Unauthorized)
      const wrong = yield* comfy("GetSystemStats", undefined, { headers: { authorization: "Bearer nope" } }).pipe(
        Effect.flip
      )
      assert.instanceOf(wrong, RpcGuards.Unauthorized)
      const stats = yield* comfy("GetSystemStats", undefined, { headers: authorization })
      assert.strictEqual(stats.system.os, "posix")
    }).pipe(Effect.scoped)
  )
})

layer(Layer.empty)("RpcGuards.layerBearerToken", (it) => {
  // A call's own headers are not trimmed as HTTP trims a header line, so
  // `authorization: "Bearer "` would match an empty token, leading/trailing
  // whitespace would never match an HTTP header, and control characters cannot
  // be sent in an HTTP header at all.
  it.effect("refuses a token that is empty, padded with whitespace, or holds an ASCII control character", () =>
    Effect.gen(function* () {
      for (const token of ["", " \t", " secret", "secret ", "\tsecret", "sec\r\nret", "sec\0ret", "sec\x7fret"]) {
        const exit = yield* Effect.exit(Layer.build(RpcGuards.layerBearerToken(Redacted.make(token))))
        assert.isTrue(
          Exit.isFailure(exit) && Cause.isIllegalArgumentError(Cause.squash(exit.cause)),
          `the token ${Formatter.format(token)} was taken`
        )
      }
      assert.isTrue(
        Exit.isSuccess(yield* Effect.exit(Layer.build(RpcGuards.layerBearerToken(Redacted.make("s3cret")))))
      )
    }).pipe(Effect.scoped)
  )
})

// A procedure that dies with a message that must not reach the caller.
class BoomRpcs extends RpcGroup.make(Rpc.make("Boom"), Rpc.make("BoomWhileInterrupted")).middleware(
  RpcGuards.HideDefects
) {}

const secret = "could not read /home/tim/secrets.json"

const BoomHandlers = BoomRpcs.toLayer({
  Boom: () => Effect.die(new Error(secret)),
  BoomWhileInterrupted: () => Effect.failCause(Cause.combine(Cause.die(new Error(secret)), Cause.interrupt()))
})

layer(Layer.merge(BoomHandlers, RpcGuards.layerHideDefects))("RpcGuards.HideDefects", (it) => {
  it.effect("sends the caller a defect without its message", () =>
    Effect.gen(function* () {
      const boom = yield* RpcTest.makeClient(BoomRpcs, { flatten: true })
      const exit = yield* boom("Boom", undefined).pipe(Effect.exit)
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
      if (Exit.isFailure(exit)) {
        assert.strictEqual(Cause.squash(exit.cause), "Internal error")
      }
    }).pipe(Effect.scoped)
  )

  it.effect("hides a defect that came with an interruption", () =>
    Effect.gen(function* () {
      const boom = yield* RpcTest.makeClient(BoomRpcs, { flatten: true })
      const exit = yield* boom("BoomWhileInterrupted", undefined).pipe(Effect.exit)
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
      if (Exit.isFailure(exit)) {
        assert.notInclude(Cause.pretty(exit.cause), "secrets.json")
      }
    }).pipe(Effect.scoped)
  )

  it.effect("hides a defect inside BearerToken when wrapped outside it, while passing Unauthorized through", () =>
    Effect.gen(function* () {
      class GuardedRpcs extends RpcGroup.make(Rpc.make("Ping"))
        .middleware(RpcGuards.BearerToken)
        .middleware(RpcGuards.HideDefects) {}
      const PingHandlers = GuardedRpcs.toLayer({ Ping: () => Effect.void })
      const brokenAuth = Layer.succeed(RpcGuards.BearerToken, (_effect, { headers }) =>
        headers["x-die"] === "1"
          ? Effect.die(new Error(secret))
          : Effect.fail(new RpcGuards.Unauthorized({ message: "missing or wrong bearer token" }))
      )
      const services = yield* Layer.build(Layer.mergeAll(PingHandlers, brokenAuth, RpcGuards.layerHideDefects))
      const client = yield* Effect.provide(RpcTest.makeClient(GuardedRpcs, { flatten: true }), services)
      const denied = yield* Effect.flip(client("Ping", undefined))
      assert.instanceOf(denied, RpcGuards.Unauthorized)
      const exit = yield* Effect.exit(client("Ping", undefined, { headers: { "x-die": "1" } }))
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause))
      if (Exit.isFailure(exit)) {
        assert.strictEqual(Cause.squash(exit.cause), "Internal error")
      }
    }).pipe(Effect.scoped)
  )
})

layer(Layer.empty)("RpcGuards.layerRateLimit", (it) => {
  it.effect.each([
    ["limit", { limit: 0, window: "1 minute" }],
    ["limit", { limit: 1.5, window: "1 minute" }],
    ["window", { limit: 5, window: "0 seconds" }],
    ["window", { limit: 5, window: Number.POSITIVE_INFINITY }]
  ] satisfies ReadonlyArray<readonly [string, RpcGuards.RateLimitOptions]>)(
    "dies when its %s is none: %j",
    ([option, options]) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(Layer.build(RpcGuards.layerRateLimit(options)))
        const defect = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
        assert.instanceOf(defect, ComfyConnection.InvalidOption)
        assert.strictEqual(defect.option, option)
      }).pipe(Effect.scoped)
  )

  it.effect("counts in the store that the program gives it, as several hosts of one limit do", () =>
    Effect.gen(function* () {
      const store = yield* Layer.build(RateLimiter.layerStoreMemory)
      class Pings extends RpcGroup.make(Rpc.make("Ping")).middleware(RpcGuards.RateLimit) {}
      const openPing = Effect.gen(function* () {
        const context = yield* Layer.build(
          Layer.merge(
            Pings.toLayer({ Ping: () => Effect.void }),
            RpcGuards.layerRateLimit({ limit: 1, window: "1 minute" }).pipe(Layer.provide(Layer.succeedContext(store)))
          )
        )
        return yield* RpcTest.makeClient(Pings, { flatten: true }).pipe(Effect.provide(context))
      })
      const [first, second] = [yield* openPing, yield* openPing]
      yield* first("Ping", undefined)
      assert.instanceOf(yield* Effect.flip(second("Ping", undefined)), RpcGuards.RateLimited)
    }).pipe(Effect.scoped)
  )
})
