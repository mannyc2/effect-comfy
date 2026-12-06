/**
 * RPC middleware a host adds to a group before serving it beyond localhost.
 *
 * - `BearerToken` checks the `authorization: Bearer <token>` header of every
 *   call and fails with `Unauthorized` otherwise. The CLI and MCP adapters send
 *   that header through their `headers` option (MCP forwards the agent's by
 *   default). A client made in process for a group with the middleware, as
 *   `RpcTest.makeClient` makes one, runs it too. `ComfyClient.layerFromConnection`
 *   calls `ComfyRpcs` without it: it serves the program that holds the
 *   connection, which needs no token.
 * - `RateLimit` enforces bounded per-key / per-procedure request rates backed
 *   by `effect/persistence/RateLimiter`, failing with `RateLimited`. Both
 *   `ComfyHost` and `MultiHost` accept an optional `RateLimit` layer from
 *   context and default to `layerRateLimitDisabled` when none is provided.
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
import { Cause, Duration, Effect, Formatter, HashSet, Layer, Option, type Redacted, Schema, String } from "effect"
import { Digest } from "effect/crypto"
import type { Headers } from "effect/http"
import { RateLimiter } from "effect/persistence"
import { RpcMiddleware } from "effect/rpc"
import * as ComfyConnection from "./ComfyConnection.ts"
import { makeVerifier } from "./internal/tokenAuth.ts"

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
 * Accepts calls that carry `token`. Dies with an `IllegalArgumentError` when
 * `token` is empty or only whitespace, has leading or trailing whitespace
 * (which HTTP strips from header values), or contains an ASCII control
 * character (which an HTTP header cannot carry).
 *
 * The header and the expected value are compared as SHA-256 digests, which
 * always have the same length, in time that does not depend on where they
 * differ, so timing tells a caller neither the token nor its length.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerBearerToken = (token: Redacted.Redacted): Layer.Layer<BearerToken> =>
  Layer.effect(
    BearerToken,
    Effect.map(makeVerifier(token), ({ checkBearer }) =>
      BearerToken.of((effect, { headers }) =>
        Effect.flatMap(checkBearer(headers), (ok) =>
          ok ? effect : Effect.fail(new Unauthorized({ message: "missing or wrong bearer token" }))
        )
      )
    )
  ).pipe(Layer.provide(Digest.layerWebCrypto))

/**
 * Options for `RpcGuards.layerRateLimit`.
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
   * bypass rate limiting for that call. Default: `"host"` (single host-wide
   * bucket).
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

/**
 * Pass-through `RateLimit` middleware performing no throttling (used by default
 * when a host has no `RateLimit` layer provided in context).
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRateLimitDisabled: Layer.Layer<RateLimit> = Layer.succeed(RateLimit, (effect) => effect)

const invalidOption = (option: string, input: unknown, expected: string) =>
  Effect.die(new ComfyConnection.InvalidOption({ option, value: Formatter.format(input), expected }))

/**
 * Provides `RpcGuards.RateLimit` backed by `effect/persistence/RateLimiter`.
 *
 * Uses an outer `RateLimiter.RateLimiter` from context when provided, else an
 * outer `RateLimiter.RateLimiterStore` (for example Redis-backed across host
 * replicas), else an in-memory store.
 *
 * Dies with `ComfyConnection.InvalidOption` when `limit` is not a positive
 * integer or `window` is not a positive finite duration.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRateLimit = (options: RateLimitOptions): Layer.Layer<RateLimit> =>
  Layer.unwrap(
    Effect.gen(function* () {
      if (!globalThis.Number.isInteger(options.limit) || options.limit <= 0) {
        return yield* invalidOption("limit", options.limit, "a positive integer")
      }
      const parsedWindow = Duration.fromInput(options.window)
      if (
        Option.isNone(parsedWindow) ||
        !Duration.isFinite(parsedWindow.value) ||
        !Duration.isPositive(parsedWindow.value)
      ) {
        return yield* invalidOption("window", options.window, "a positive finite duration")
      }
      const window = parsedWindow.value
      const procedureSet =
        options.procedures === undefined ? Option.none() : Option.some(HashSet.fromIterable(options.procedures))

      const existingLimiter = yield* Effect.serviceOption(RateLimiter.RateLimiter)
      const existingStore = yield* Effect.serviceOption(RateLimiter.RateLimiterStore)
      const limiterLayer = Option.match(existingLimiter, {
        onSome: (limiter) => Layer.succeed(RateLimiter.RateLimiter, limiter),
        onNone: () =>
          RateLimiter.layer.pipe(
            Layer.provide(
              Option.match(existingStore, {
                onSome: (store) => Layer.succeed(RateLimiter.RateLimiterStore, store),
                onNone: () => RateLimiter.layerStoreMemory
              })
            )
          )
      })

      return Layer.effect(
        RateLimit,
        Effect.map(RateLimiter.RateLimiter, (limiter) =>
          RateLimit.of((effect, { headers, rpc }) => {
            const procedure = String.replace(rpc.key, "effect/rpc/Rpc/", "")
            if (Option.isSome(procedureSet) && !HashSet.has(procedureSet.value, procedure)) {
              return effect
            }
            const key = options.key === undefined ? "host" : options.key({ procedure, headers })
            if (key === undefined) {
              return effect
            }
            return limiter
              .consume({
                key,
                limit: options.limit,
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
        )
      ).pipe(Layer.provide(limiterLayer))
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
