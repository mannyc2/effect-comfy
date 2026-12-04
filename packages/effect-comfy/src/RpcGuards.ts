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
import { Cause, Effect, Layer, type Redacted, Schema } from "effect"
import { Digest } from "effect/crypto"
import { RpcMiddleware } from "effect/rpc"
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
