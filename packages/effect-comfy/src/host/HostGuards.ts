/**
 * RPC middleware for a multi-backend ComfyUI host.
 *
 * `Routing` attaches the typed `HostError` union (`UnknownBackend`,
 * `NoAvailableBackend`, `BackendRequired`, `RateLimited`) to `MultiHostRpcs`
 * on the wire and parses/validates routing headers (`x-comfy-backend`,
 * `x-comfy-tags`, `x-comfy-affinity`) into `RoutingContext` **before** any
 * handler runs — rejecting unknown backend names before `LayerMap` is touched.
 *
 * Apply `Routing` inside `RpcGuards.BearerToken` and `RpcGuards.HideDefects`
 * (`ComfyRpcs.middleware(HostGuards.Routing).middleware(RpcGuards.BearerToken).middleware(RpcGuards.HideDefects)`)
 * so unauthenticated callers always fail with `Unauthorized` first and cannot
 * enumerate valid backend names.
 *
 * @since 0.0.3
 */
import { Array, Context, Effect, Layer, Option, type Redacted, Schema, String } from "effect"
import { Digest } from "effect/crypto"
import { Headers } from "effect/http"
import { RpcMiddleware } from "effect/rpc"
import { backendHeader, tagsHeader } from "../ComfyClient.ts"
import { makeVerifier } from "../internal/tokenAuth.ts"
import { Unauthorized } from "../RpcGuards.ts"
import { HostError, UnknownBackend } from "./HostError.ts"
import { BackendId } from "./HostSchema.ts"

/**
 * RPC header carrying an optional model/checkpoint affinity key for consistent
 * hashing routers.
 *
 * @since 0.0.3
 * @category constants
 */
export const affinityHeader = "x-comfy-affinity"

/**
 * Parsed, validated routing metadata provided to multi-host RPC handlers by
 * `HostGuards.Routing`.
 *
 * @since 0.0.3
 * @category models
 */
export interface RoutingMetadata {
  /** Validated registered backend id when targeted explicitly, else none. */
  readonly backendId: Option.Option<BackendId>
  /** Required capability tags parsed from `x-comfy-tags`. */
  readonly tags: ReadonlyArray<string>
  /** Optional affinity key parsed from `x-comfy-affinity`. */
  readonly affinityKey: Option.Option<string>
  /** True when the call arrived on a pinned `/backends/:backend/rpc` socket. */
  readonly pinned: boolean
}

/**
 * Per-request routing context supplied to handlers by `HostGuards.Routing`.
 *
 * @since 0.0.3
 * @category services
 */
export class RoutingContext extends Context.Service<RoutingContext, RoutingMetadata>()(
  "effect-comfy/host/HostGuards/RoutingContext"
) {}

/**
 * RPC middleware that validates routing headers, exposes `RoutingContext` to
 * handlers, and carries `HostError` on the RPC wire.
 *
 * @since 0.0.3
 * @category middleware
 */
export class Routing extends RpcMiddleware.Service<Routing, { readonly provides: RoutingContext }>()(
  "effect-comfy/host/HostGuards/Routing",
  { error: HostError }
) {}

const decodeBackendId = Schema.decodeUnknownOption(BackendId)

// Bound untrusted header values so callers cannot reflect megabytes back in
// `UnknownBackend` / `NoMatchingTags` error payloads or bloat routing keys.
const maxEchoedBackendId = 128
const maxTags = 32
const maxTagLength = 64
const maxAffinityLength = 256

const boundHeaderValue = (raw: string, max: number): string => String.toWellFormed(String.slice(0, max)(raw))

const echoBackendId = (raw: string): string => boundHeaderValue(raw, maxEchoedBackendId)

const parseTags = (headers: Headers.Headers): ReadonlyArray<string> =>
  Option.match(Headers.get(headers, tagsHeader), {
    onNone: () => [],
    onSome: (raw) =>
      Array.take(
        Array.dedupe(
          Array.map(
            Array.filter(
              Array.map(String.split(raw, ","), (part) => String.trim(part)),
              (part) => !String.isEmpty(part)
            ),
            (part) => boundHeaderValue(part, maxTagLength)
          )
        ),
        maxTags
      )
  })

const parseAffinity = (headers: Headers.Headers): Option.Option<string> =>
  Option.flatMap(Headers.get(headers, affinityHeader), (raw) => {
    const trimmed = String.trim(raw)
    return String.isEmpty(trimmed) ? Option.none() : Option.some(boundHeaderValue(trimmed, maxAffinityLength))
  })

const resolveBackend = Effect.fnUntraced(function* (
  raw: string,
  hasBackend: (id: BackendId) => Effect.Effect<boolean>
): Effect.fn.Return<BackendId, UnknownBackend> {
  const decoded = decodeBackendId(raw)
  if (Option.isNone(decoded) || !(yield* hasBackend(decoded.value))) {
    return yield* new UnknownBackend({ backendId: echoBackendId(raw) })
  }
  return decoded.value
})

/**
 * Options for `layerRouting`.
 *
 * @since 0.0.3
 * @category models
 */
export interface RoutingOptions {
  /** Checks whether a validated `BackendId` is registered in the active pool. */
  readonly hasBackend: (id: BackendId) => Effect.Effect<boolean>
  /**
   * Internal server-only header name used by `/backends/:backend/rpc` to pass
   * the URL-pinned backend id into the shared pinned RPC server. Omit for
   * standard `/rpc` routing.
   */
  readonly pinnedHeader?: string | undefined
}

/**
 * Implements `Routing` middleware: validates any explicit backend id against
 * `BackendId` and `hasBackend` before touching `LayerMap`, parses `x-comfy-tags`
 * and `x-comfy-affinity`, and provides `RoutingContext` to the handler.
 *
 * @since 0.0.3
 * @category layers
 */
export const layerRouting = (options: RoutingOptions): Layer.Layer<Routing> =>
  Layer.succeed(
    Routing,
    Routing.of((effect, { headers }) =>
      Effect.gen(function* () {
        if (options.pinnedHeader !== undefined) {
          const raw = Option.getOrElse(Headers.get(headers, options.pinnedHeader), () => "")
          const backendId = yield* resolveBackend(raw, options.hasBackend)
          return yield* Effect.provideService(effect, RoutingContext, {
            backendId: Option.some(backendId),
            tags: [],
            affinityKey: Option.none(),
            pinned: true
          })
        }
        const header = Headers.get(headers, backendHeader)
        const backendId = Option.isSome(header)
          ? Option.some(yield* resolveBackend(header.value, options.hasBackend))
          : Option.none<BackendId>()
        return yield* Effect.provideService(effect, RoutingContext, {
          backendId,
          tags: parseTags(headers),
          affinityKey: parseAffinity(headers),
          pinned: false
        })
      })
    )
  )

/**
 * RPC middleware guarding mutating cluster administration procedures
 * (`ClusterAdminRpcs`) with an admin bearer token (which defaults to the host
 * token unless a dedicated `adminToken` is configured).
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
      AdminBearerToken.of((effect, { headers }) =>
        Effect.flatMap(checkBearer(headers), (ok) =>
          ok ? effect : Effect.fail(new Unauthorized({ message: "missing or wrong admin bearer token" }))
        )
      )
    )
  ).pipe(Layer.provide(Digest.layerWebCrypto))
