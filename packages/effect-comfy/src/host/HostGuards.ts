/**
 * Host-specific RPC authentication middleware (`AdminBearerToken`) guarding
 * mutating cluster administration procedures (`ClusterAdminRpcs`) and the
 * server log (`SubscribeLogs` on `MultiHost`).
 *
 * General RPC guards (`BearerToken`, `RateLimit`, `HideDefects`) live in root
 * `RpcGuards`, and routing header middleware (`Routing`, `RoutingContext`,
 * `withBackend`, `withTags`, `withAffinity`) lives in `effect-comfy/pool`'s
 * `PoolRouting`.
 *
 * @since 0.0.3
 */
import { Effect, Layer, type Redacted } from "effect"
import { Digest } from "effect/crypto"
import { RpcMiddleware } from "effect/rpc"
import { tokenGuard } from "../internal/host.ts"
import { adminTokenRefused, makeVerifier } from "../internal/tokenAuth.ts"
import { Unauthorized } from "../RpcGuards.ts"

/**
 * RPC middleware guarding mutating cluster administration procedures
 * (`ClusterAdminRpcs`) and `MultiHost`'s `SubscribeLogs` with an admin bearer
 * token, which is the host's own token unless the host has an `adminToken`.
 *
 * @since 0.0.3
 * @category middleware
 */
export class AdminBearerToken extends RpcMiddleware.Service<AdminBearerToken>()(
  "effect-comfy/host/HostGuards/AdminBearerToken",
  { error: Unauthorized }
) {}

/**
 * Implements `AdminBearerToken` with constant-time SHA-256 verification of
 * `token` (mirroring `RpcGuards.layerBearerToken`). Fails with `Unauthorized`
 * unless the request carries `Authorization: Bearer <token>`.
 *
 * Dies with `IllegalArgumentError` when `token` is empty, has leading or
 * trailing whitespace, or contains an ASCII control character.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerAdminBearerToken = (token: Redacted.Redacted): Layer.Layer<AdminBearerToken> =>
  Layer.effect(
    AdminBearerToken,
    Effect.map(makeVerifier(token), ({ checkBearer }) =>
      AdminBearerToken.of(tokenGuard((headers) => checkBearer(headers), adminTokenRefused))
    )
  ).pipe(Layer.provide(Digest.layerWebCrypto))
