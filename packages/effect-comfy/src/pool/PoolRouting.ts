/**
 * Per-call routing headers (`withBackend`, `withTags`, `withAffinity`) and
 * `Routing` RPC middleware for a multi-backend ComfyUI pool.
 *
 * `Routing` attaches the typed `PoolError` union (`UnknownBackend`,
 * `NoAvailableBackend`, `BackendRequired`, `UploadNotCopied`) and
 * parses/validates routing
 * headers (`x-comfy-backend`, `x-comfy-tags`, `x-comfy-affinity`) into
 * `RoutingContext` **before** any handler runs — rejecting unknown backend
 * names before `LayerMap` is touched.
 *
 * When served behind a network host (`MultiHost`), wrap `Routing` inside
 * `RpcGuards.RateLimit`, `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`
 * so unauthenticated and rate-limited callers fail before backend existence is
 * checked.
 *
 * Over the network, call a `MultiHost` through `ClusterClient.layerComfyClient`
 * or `ClusterClient.layerRemote` from `effect-comfy/host`, which decode these
 * errors: `ComfyClient.layerRemote` decodes only a `ComfyHost`'s, so an
 * unknown backend or unmatched tags reach it as defects.
 *
 * @since 0.0.3
 */
import { Array, Context, Effect, Function, Layer, Option, Schema, type Stream, String } from "effect"
import { Headers } from "effect/http"
import { RpcMiddleware } from "effect/rpc"
import * as ComfyClient from "../ComfyClient.ts"
import { PoolError, UnknownBackend } from "./PoolError.ts"
import { BackendId } from "./PoolSchema.ts"

/**
 * RPC header naming the target ComfyUI backend in a pool.
 *
 * @since 0.0.3
 * @category constants
 */
export const backendHeader = "x-comfy-backend"

/**
 * RPC header naming required backend capability tags (comma-separated).
 *
 * @since 0.0.3
 * @category constants
 */
export const tagsHeader = "x-comfy-tags"

/**
 * RPC header carrying an optional model/checkpoint affinity key for
 * consistent-hashing routers (`ComfyRouter.layerConsistentHash`).
 *
 * @since 0.0.3
 * @category constants
 */
export const affinityHeader = "x-comfy-affinity"

/**
 * Attaches `x-comfy-backend` to every outgoing RPC call made inside `self`
 * (either an `Effect` or a `Stream`), pinning pooled calls to `backend`.
 * Against a `MultiHost`, connect with `ClusterClient` (see the module notes).
 *
 * **Example** (Pinning an RPC call to a named backend)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Headers } from "effect/http"
 * import { RpcClient } from "effect/rpc"
 * import { PoolRouting } from "effect-comfy/pool"
 *
 * const read = Effect.map(RpcClient.CurrentHeaders, (headers) => Headers.get(headers, PoolRouting.backendHeader))
 *
 * Effect.runSync(read.pipe(PoolRouting.withBackend("gpu-0"))) // => Option.some("gpu-0")
 * ```
 *
 * @since 0.0.3
 * @category headers
 */
export const withBackend: {
  (backend: string): <A, E, R, Self extends Effect.Effect<A, E, R> | Stream.Stream<A, E, R>>(self: Self) => Self
  <A, E, R>(self: Effect.Effect<A, E, R>, backend: string): Effect.Effect<A, E, R>
  <A, E, R>(self: Stream.Stream<A, E, R>, backend: string): Stream.Stream<A, E, R>
} = Function.dual(2, <A, E, R>(self: Effect.Effect<A, E, R> | Stream.Stream<A, E, R>, backend: string) =>
  ComfyClient.withHeaders({ [backendHeader]: backend })(self)
)

/**
 * Attaches `x-comfy-tags` to every outgoing RPC call made inside `self`
 * (either an `Effect` or a `Stream`), restricting pooled routing to backends
 * carrying all given `tags`. Against a `MultiHost`, connect with
 * `ClusterClient` (see the module notes).
 *
 * **Example** (Requiring capability tags on pooled RPC calls)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Headers } from "effect/http"
 * import { RpcClient } from "effect/rpc"
 * import { PoolRouting } from "effect-comfy/pool"
 *
 * const read = Effect.map(RpcClient.CurrentHeaders, (headers) => Headers.get(headers, PoolRouting.tagsHeader))
 *
 * Effect.runSync(read.pipe(PoolRouting.withTags(["flux", "80gb"]))) // => Option.some("flux,80gb")
 * ```
 *
 * @since 0.0.3
 * @category headers
 */
export const withTags: {
  (
    tags: ReadonlyArray<string>
  ): <A, E, R, Self extends Effect.Effect<A, E, R> | Stream.Stream<A, E, R>>(self: Self) => Self
  <A, E, R>(self: Effect.Effect<A, E, R>, tags: ReadonlyArray<string>): Effect.Effect<A, E, R>
  <A, E, R>(self: Stream.Stream<A, E, R>, tags: ReadonlyArray<string>): Stream.Stream<A, E, R>
} = Function.dual(2, <A, E, R>(self: Effect.Effect<A, E, R> | Stream.Stream<A, E, R>, tags: ReadonlyArray<string>) =>
  ComfyClient.withHeaders({ [tagsHeader]: Array.join(tags, ",") })(self)
)

/**
 * Attaches `x-comfy-affinity` to every outgoing RPC call made inside `self`
 * (either an `Effect` or a `Stream`), hinting consistent-hashing routers
 * (`ComfyRouter.layerConsistentHash`) to prefer the same warm GPU for matching
 * keys.
 *
 * **Example** (Attaching a model affinity key to pooled RPC calls)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Headers } from "effect/http"
 * import { RpcClient } from "effect/rpc"
 * import { PoolRouting } from "effect-comfy/pool"
 *
 * const read = Effect.map(RpcClient.CurrentHeaders, (headers) => Headers.get(headers, PoolRouting.affinityHeader))
 *
 * Effect.runSync(read.pipe(PoolRouting.withAffinity("flux-dev"))) // => Option.some("flux-dev")
 * ```
 *
 * @since 0.0.3
 * @category headers
 */
export const withAffinity: {
  (affinityKey: string): <A, E, R, Self extends Effect.Effect<A, E, R> | Stream.Stream<A, E, R>>(self: Self) => Self
  <A, E, R>(self: Effect.Effect<A, E, R>, affinityKey: string): Effect.Effect<A, E, R>
  <A, E, R>(self: Stream.Stream<A, E, R>, affinityKey: string): Stream.Stream<A, E, R>
} = Function.dual(2, <A, E, R>(self: Effect.Effect<A, E, R> | Stream.Stream<A, E, R>, affinityKey: string) =>
  ComfyClient.withHeaders({ [affinityHeader]: affinityKey })(self)
)

/**
 * Parsed, validated routing metadata provided to pooled RPC handlers by
 * `PoolRouting.Routing`.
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
  /** True when the call arrived on a pinned `/backends/:backend/rpc` route. */
  readonly pinned: boolean
}

/**
 * Per-request routing context supplied to handlers by `PoolRouting.Routing`.
 *
 * @since 0.0.3
 * @category services
 */
export class RoutingContext extends Context.Service<RoutingContext, RoutingMetadata>()(
  "effect-comfy/pool/PoolRouting/RoutingContext"
) {}

/**
 * RPC middleware that validates routing headers, exposes `RoutingContext` to
 * handlers, and carries `PoolError`.
 *
 * @since 0.0.3
 * @category middleware
 */
export class Routing extends RpcMiddleware.Service<Routing, { readonly provides: RoutingContext }>()(
  "effect-comfy/pool/PoolRouting/Routing",
  { error: PoolError }
) {}

const decodeBackendId = Schema.decodeUnknownOption(BackendId)

// Bound untrusted header values so callers cannot reflect megabytes back in
// `UnknownBackend` / `NoMatchingTags` error payloads or bloat routing keys.
const maxEchoedBackendId = 128
const maxTags = 32
const maxTagLength = 64
const maxAffinityLength = 256

const boundHeaderValue = (raw: string, max: number): string => String.toWellFormed(String.slice(raw, 0, max))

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
   * Internal server-only header name used by pinned routes to pass the
   * URL-pinned backend id into the RPC server. Omit for standard routing.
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
