import { assert, layer } from "@effect/vitest"
import { Array, Cause, Context, Effect, Exit, Formatter, Layer, Redacted, Result } from "effect"
import { RateLimiter } from "effect/persistence"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { ComfyConnection, RpcGuards } from "../src/index.ts"
import { MultiHost } from "../src/host/index.ts"
import { authorization, Env, guardedClient, token as userToken } from "./ComfyRpcEnv.ts"
import { defectOf } from "./defects.ts"
import { adminToken, bearer, openHost, openPoolHost } from "./hosts.ts"
import { openPool, Platform } from "./pools.ts"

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

// A call that says users may make it, and one that says nothing.
class DoorRpcs extends RpcGroup.make(
  Rpc.make("ForUsers").annotate(RpcGuards.Access, "user"),
  Rpc.make("Unsaid")
).middleware(RpcGuards.BearerToken) {}
const DoorHandlers = DoorRpcs.toLayer({ ForUsers: () => Effect.void, Unsaid: () => Effect.void })

layer(DoorHandlers)("A call's Access", (it) => {
  it.effect.each<
    readonly [
      name: string,
      options: Parameters<typeof RpcGuards.layerBearerToken>[1],
      user: string | undefined,
      admin: string | undefined
    ]
  >([
    ["keeps one that says nothing for the admin", { adminToken }, "missing or wrong admin bearer token", undefined],
    ["keeps none back when there is one token", undefined, undefined, "missing or wrong bearer token"]
  ])("%s", ([, options, user, admin]) =>
    Effect.gen(function* () {
      const guard = yield* Layer.build(RpcGuards.layerBearerToken(userToken, options))
      const doors = yield* Effect.provide(RpcTest.makeClient(DoorRpcs, { flatten: true }), guard)
      const refusal = (tag: "ForUsers" | "Unsaid", sent: Redacted.Redacted) =>
        Effect.map(Effect.result(doors(tag, undefined, { headers: bearer(sent) })), (result) =>
          Result.isFailure(result) ? result.failure.message : undefined
        )
      assert.isUndefined(yield* refusal("ForUsers", userToken))
      assert.strictEqual(yield* refusal("Unsaid", userToken), user)
      assert.strictEqual(yield* refusal("Unsaid", adminToken), admin)
      assert.strictEqual(yield* refusal("ForUsers", adminToken), admin)
    }).pipe(Effect.scoped)
  )

  it.effect("is the admin's for the log and for what changes a pool, and for nothing else a host serves", () =>
    Effect.sync(() => {
      const served = MultiHost.MultiHostClusterRpcs.requests.values()
      assert.deepStrictEqual(
        Array.map(
          Array.filter(
            Array.fromIterable(served),
            ({ annotations }) => Context.get(annotations, RpcGuards.Access) === "admin"
          ),
          ({ _tag }) => _tag
        ),
        ["SubscribeLogs", "DrainBackend", "UndrainBackend", "ResetCircuit"]
      )
    })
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

const assertUnlimited = <A, E, R>(host: Effect.Effect<A, E, R>) =>
  Effect.map(defectOf(host), (defect) => {
    assert.deepStrictEqual(
      defect,
      new ComfyConnection.InvalidOption({
        option: "rateLimit",
        value: "undefined",
        expected: "set, since a RateLimit provided around a host does not limit it"
      })
    )
  })

// Until 0.0.13 this was how to limit a host, and it would now have no limit.
layer(Layer.mergeAll(Env, Platform, RpcGuards.layerRateLimit({ limit: 1, window: "1 minute" })))(
  "Inside a RateLimit, which would not limit it,",
  (it) => {
    it.effect("a host of one ComfyUI doesn't start", () => assertUnlimited(openHost()))
    // The fakes of its pool do, whose own host has no limit.
    it.effect("a host of several doesn't start", () =>
      Effect.flatMap(openPool([{}]), (pool) => assertUnlimited(openPoolHost(pool)))
    )
  }
)

class Pings extends RpcGroup.make(Rpc.make("Ping")).middleware(RpcGuards.RateLimit) {}

const openPings = Effect.fnUntraced(function* (options: RpcGuards.RateLimitOptions, memoMap?: Layer.MemoMap) {
  const context = yield* Layer.buildWithMemoMap(
    Layer.merge(Pings.toLayer({ Ping: () => Effect.void }), RpcGuards.layerRateLimit(options)),
    memoMap ?? (yield* Layer.makeMemoMap),
    yield* Effect.scope
  )
  return yield* RpcTest.makeClient(Pings, { flatten: true }).pipe(Effect.provide(context))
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
        const defect = yield* defectOf(Layer.build(RpcGuards.layerRateLimit(options)))
        assert.instanceOf(defect, ComfyConnection.InvalidOption)
        assert.strictEqual(defect.option, option)
      }).pipe(Effect.scoped)
  )

  // Two limits of one program, whose layers share what they can.
  const openTwo = Effect.fnUntraced(function* (limits: readonly [first: number, second: number]) {
    const memoMap = yield* Layer.makeMemoMap
    const open = (limit: number) => openPings({ limit, window: "1 minute" }, memoMap)
    return [yield* open(limits[0]), yield* open(limits[1])] as const
  })

  it.effect("counts in the store that the program gives it, as several hosts of one limit do", () =>
    Effect.gen(function* () {
      const store = yield* Layer.build(RateLimiter.layerStoreMemory)
      const [first, second] = yield* openTwo([1, 1]).pipe(Effect.provide(store))
      yield* first("Ping", undefined)
      assert.instanceOf(yield* Effect.flip(second("Ping", undefined)), RpcGuards.RateLimited)
    }).pipe(Effect.scoped)
  )

  it.effect("counts apart from another limit without one", () =>
    Effect.gen(function* () {
      const [loose, tight] = yield* openTwo([600, 1])
      yield* loose("Ping", undefined)
      yield* tight("Ping", undefined)
      yield* loose("Ping", undefined)
      assert.instanceOf(yield* Effect.flip(tight("Ping", undefined)), RpcGuards.RateLimited)
    }).pipe(Effect.scoped)
  )
})

layer(Layer.mergeAll(Env, Platform, RateLimiter.layerStoreMemory))("In a store that several limits share,", (it) => {
  const keys: ReadonlyArray<readonly [name: string, key?: () => string]> = [["none"], ["the same", () => "everyone"]]

  it.effect.each(keys)("a loose limit doesn't loosen a host's, with a key of %s for both", ([, key]) =>
    Effect.gen(function* () {
      const byKey = key === undefined ? {} : { key }
      const loose = yield* openPings({ limit: 600, window: "1 minute", ...byKey })
      const hosts = Effect.flatMap(openHost({ rateLimit: { limit: 1, window: "1 minute", ...byKey } }), (host) =>
        host.client()
      )
      const [first, second] = [yield* hosts, yield* hosts]
      yield* loose("Ping", undefined)
      yield* first("GetSystemStats")
      yield* loose("Ping", undefined)
      // Two hosts still count together.
      const refused = yield* Effect.flip(second("GetSystemStats"))
      assert.strictEqual(refused.message, "Rate limit exceeded: try again in 1m")
    }).pipe(Effect.scoped)
  )
})
