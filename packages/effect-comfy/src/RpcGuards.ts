/**
 * RPC middleware a host adds to a group before serving it beyond localhost.
 *
 * - `BearerToken` checks the `authorization: Bearer <token>` header of every
 *   call and fails with `Unauthorized` otherwise. With an admin token besides,
 *   a procedure says who may call it (`Access`). The CLI and MCP adapters send
 *   that header through their `headers` option (MCP forwards the agent's by
 *   default). A client made in process for a group with the middleware, as
 *   `RpcTest.makeClient` makes one, runs it too. `ComfyClient.layerFromConnection`
 *   calls `ComfyRpcs` without it: it serves the program that holds the
 *   connection, which needs no token.
 * - `RateLimit` enforces bounded per-key / per-procedure request rates backed
 *   by `effect/persistence/RateLimiter`, failing with `RateLimited`. It is the
 *   `rateLimit` option of `ComfyHost` and `MultiHost`; `layerRateLimit` is for
 *   procedures of your own.
 * - `HideDefects` keeps defect messages off the wire: it logs a defect with
 *   its full cause on the server and sends the caller "Internal error". Effect
 *   RPC otherwise encodes a defect's name and message for the client, and a
 *   message can carry a file path or a prompt.
 *
 * ```ts
 * const Served = ComfyRpcs.ComfyRpcs.middleware(RpcGuards.BearerToken).middleware(RpcGuards.HideDefects)
 * RpcServer.layer(Served).pipe(
 *   Layer.provide([ComfyHandlers.layer, RpcGuards.layerHideDefects, RpcGuards.layerBearerToken(token)])
 * )
 * ```
 *
 * @since 0.0.0
 */
import { Cause, Context, Duration, Effect, HashSet, Layer, Option, type Redacted, Schema, String } from "effect"
import { Digest } from "effect/crypto"
import type { Headers } from "effect/http"
import { RateLimiter } from "effect/persistence"
import { RpcMiddleware } from "effect/rpc"
import * as CheckOption from "./internal/checkOption.ts"
import { makeVerifier, tokenGuard } from "./internal/tokenAuth.ts"

export { Access, type AccessLevel } from "./internal/access.ts"

/**
 * The call carried no bearer token, or the wrong one.
 *
 * @since 0.0.0
 * @category errors
 */
export class Unauthorized extends Schema.TaggedError<Unauthorized, { readonly brand: unique symbol }>()(
  "Unauthorized",
  { message: Schema.String }
) {}

/**
 * The caller exceeded a configured request or admission rate limit on the host.
 *
 * @since 0.0.3
 * @category errors
 */
export class RateLimited extends Schema.TaggedError<RateLimited, { readonly brand: unique symbol }>()("RateLimited", {
  message: Schema.String,
  retryAfterMs: Schema.optional(Schema.Int)
}) {}

/**
 * Requires `authorization: Bearer <token>` on every call.
 *
 * @since 0.0.0
 * @category middleware
 */
export class BearerToken extends RpcMiddleware.Service<BearerToken>()("effect-comfy/RpcGuards/BearerToken", {
  error: Unauthorized
}) {}

/**
 * Accepts calls that carry `token`. With an `adminToken`, that one is accepted
 * too, and it alone for a procedure whose `Access` is not `"user"`. Dies with
 * an `IllegalArgumentError` when a token is empty or only whitespace, has
 * leading or trailing whitespace (which HTTP strips from header values), or
 * contains an ASCII control character (which an HTTP header cannot carry).
 *
 * The header and the expected value are compared as SHA-256 digests, which
 * always have the same length, in time that does not depend on where they
 * differ, so timing tells a caller neither the token nor its length.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerBearerToken = (
  token: Redacted.Redacted,
  options?: { readonly adminToken?: Redacted.Redacted | undefined }
): Layer.Layer<BearerToken> =>
  Layer.effect(
    BearerToken,
    Effect.gen(function* () {
      const user = yield* makeVerifier(token)
      const admin = options?.adminToken === undefined ? undefined : yield* makeVerifier(options.adminToken)
      return BearerToken.of(
        tokenGuard(user.checkBearer, admin?.checkBearer, (message) => new Unauthorized({ message }))
      )
    })
  ).pipe(Layer.provide(Digest.layerWebCrypto))

/**
 * Options for `RpcGuards.layerRateLimit`, and for the `rateLimit` of a host.
 *
 * @since 0.0.3
 * @category models
 */
export interface RateLimitOptions {
  /** Maximum requests admitted per `window` for each rate-limit key. Must be a positive integer. */
  readonly limit: number
  /** Window duration (e.g. `"1 minute"`). Must be a positive finite duration. */
  readonly window: Duration.Input
  /** Algorithm passed to `effect/persistence/RateLimiter`. Default: `"token-bucket"`. */
  readonly algorithm?: "fixed-window" | "token-bucket" | undefined
  /**
   * Extracts a rate-limit bucket key for one RPC call. Return `undefined` to
   * bypass rate limiting for that call. Default: one bucket for all calls.
   */
  readonly key?: (request: { readonly procedure: string; readonly headers: Headers.Headers }) => string | undefined
  /**
   * Optional list of procedure tags to rate-limit (for example
   * `["QueuePrompt", "Run", "RunTemplate"]`). When omitted, every procedure in
   * the guarded group is rate-limited.
   */
  readonly procedures?: ReadonlyArray<string> | undefined
}

/**
 * RPC middleware enforcing bounded request rates before a request runs its
 * handler. Fails with wire-safe `RateLimited`.
 *
 * @since 0.0.3
 * @category middleware
 */
export class RateLimit extends RpcMiddleware.Service<RateLimit>()("effect-comfy/RpcGuards/RateLimit", {
  error: RateLimited
}) {}

// The program's limiter, or one with the program's store. Without either, one
// that counts for itself: the layers of `RateLimiter` are shared in a program, and
// with the default key two limits in one store count each other's calls.
const currentLimiter = Effect.gen(function* () {
  const limiter = yield* Effect.serviceOption(RateLimiter.RateLimiter)
  if (Option.isSome(limiter)) {
    return limiter.value
  }
  const given = yield* Effect.serviceOption(RateLimiter.RateLimiterStore)
  const store = Option.isSome(given)
    ? given.value
    : Context.get(yield* Layer.build(Layer.fresh(RateLimiter.layerStoreMemory)), RateLimiter.RateLimiterStore)
  return yield* Effect.provideService(RateLimiter.make, RateLimiter.RateLimiterStore, store)
})

/**
 * Pass-through `RateLimit` middleware performing no throttling, as a host has
 * without `rateLimit`. Provided around such a host, it says that no limit is
 * meant, whatever `RateLimit` is around both.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRateLimitDisabled: Layer.Layer<RateLimit> = Layer.succeed(RateLimit, (effect) => effect)

/**
 * Provides `RpcGuards.RateLimit` backed by `effect/persistence/RateLimiter`.
 *
 * Uses an outer `RateLimiter.RateLimiter` from context when provided, else an
 * outer `RateLimiter.RateLimiterStore` (for example Redis-backed across host
 * replicas), else an in-memory store of its own. Limits that share a store
 * count together where their keys are equal, as the default ones are. The
 * `rateLimit` of a host counts together with that of other hosts only.
 *
 * Dies with `ComfyConnection.InvalidOption` when `limit` is not a positive
 * integer or `window` is not a positive finite duration.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRateLimit = (options: RateLimitOptions): Layer.Layer<RateLimit> =>
  Layer.effect(
    RateLimit,
    Effect.gen(function* () {
      const limit = yield* CheckOption.positiveInteger("limit", options.limit)
      const window = yield* CheckOption.positiveDuration("window", options.window)
      const procedureSet =
        options.procedures === undefined ? Option.none() : Option.some(HashSet.fromIterable(options.procedures))

      const limiter = yield* currentLimiter

      return RateLimit.of((effect, { headers, rpc }) => {
        const procedure = String.replace(rpc.key, "effect/rpc/Rpc/", "")
        if (Option.isSome(procedureSet) && !HashSet.has(procedureSet.value, procedure)) {
          return effect
        }
        const key = options.key === undefined ? "all" : options.key({ procedure, headers })
        if (key === undefined) {
          return effect
        }
        return limiter
          .consume({
            key,
            limit,
            window,
            algorithm: options.algorithm ?? "token-bucket",
            onExceeded: "fail"
          })
          .pipe(
            Effect.asVoid,
            Effect.catchReasons("RateLimiterError", {
              RateLimitExceeded: (reason) => {
                const rawMs = Duration.toMillis(reason.retryAfter)
                const retryAfterMs = globalThis.Number.isFinite(rawMs) ? Math.max(0, Math.ceil(rawMs)) : undefined
                return Effect.fail(
                  new RateLimited({
                    message: "Rate limit exceeded",
                    ...(retryAfterMs === undefined ? {} : { retryAfterMs })
                  })
                )
              },
              // Fail open on transient store errors after logging so an
              // outage in the rate-limit store does not blackhole GPUs.
              RateLimitStoreError: (_reason, error) => Effect.logWarning("RateLimiter store error", error)
            }),
            Effect.andThen(effect)
          )
      })
    })
  )

/**
 * Replaces a defect's message with "Internal error" before it is sent.
 *
 * @since 0.0.0
 * @category middleware
 */
export class HideDefects extends RpcMiddleware.Service<HideDefects>()("effect-comfy/RpcGuards/HideDefects") {}

/**
 * Logs each defect with its full cause, then sends the caller "Internal
 * error". Failures declared by the procedure and interruptions pass through.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerHideDefects: Layer.Layer<HideDefects> = Layer.succeed(HideDefects, (effect) =>
  Effect.catchCauseIf(
    effect,
    // A cause can hold a defect beside an interruption; its message stays hidden too.
    (cause) => Cause.hasDies(cause),
    (cause) =>
      Effect.andThen(Effect.logError("An RPC handler failed with a defect", cause), Effect.die("Internal error"))
  )
)
