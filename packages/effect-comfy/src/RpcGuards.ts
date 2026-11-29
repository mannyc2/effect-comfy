/**
 * RPC middleware a host adds to a group before serving it beyond localhost.
 *
 * - `BearerToken` checks the `authorization: Bearer <token>` header of every
 *   call and fails with `Unauthorized` otherwise. The CLI and MCP adapters send
 *   that header through their `headers` option (MCP forwards the agent's by
 *   default), and the in-process client (`RpcTest.makeClient`) runs the same
 *   middleware, so no caller goes around it.
 * - `HideDefects` keeps defect messages off the wire: it logs a defect with
 *   its full cause on the server and sends the caller "Internal error". Effect
 *   RPC otherwise encodes a defect's name and message for the client, and a
 *   message can carry a file path or a prompt.
 *
 * ```ts
 * const Served = ComfyRpcs.ComfyRpcs.middleware(RpcGuards.HideDefects).middleware(RpcGuards.BearerToken)
 * RpcServer.layer(Served).pipe(
 *   Layer.provide([ComfyHandlers.layer, RpcGuards.layerHideDefects, RpcGuards.layerBearerToken(token)])
 * )
 * ```
 *
 * @since 0.0.0
 */
import { Cause, Effect, Layer, Option, Redacted, Schema, String } from "effect"
import { Headers } from "effect/http"
import { RpcMiddleware } from "effect/rpc"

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

// Compares in time that depends only on the lengths, not on where they differ.
const sameText = (a: string, b: string): boolean => {
  let difference = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const code = (text: string) => Option.getOrElse(String.charCodeAt(text, i), () => 0)
    difference |= code(a) ^ code(b)
  }
  return difference === 0
}

/**
 * Accepts calls that carry `token`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerBearerToken = (token: Redacted.Redacted): Layer.Layer<BearerToken> =>
  Layer.succeed(BearerToken, (effect, { headers }) => {
    const expected = `Bearer ${Redacted.value(token)}`
    const given = Option.getOrElse(Headers.get(headers, "authorization"), () => "")
    return sameText(given, expected)
      ? effect
      : Effect.fail(new Unauthorized({ message: "missing or wrong bearer token" }))
  })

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
    (cause) => Cause.hasDies(cause) && !Cause.hasInterrupts(cause),
    (cause) =>
      Effect.andThen(Effect.logError("An RPC handler failed with a defect", cause), Effect.die("Internal error"))
  )
)
