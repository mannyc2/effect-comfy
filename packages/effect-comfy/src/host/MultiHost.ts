/**
 * Thin multi-backend HTTP/WebSocket RPC and media host layered over
 * `effect-comfy/pool`.
 *
 * Serves `MultiHostRpcs` (every `ComfyRpcs` procedure via
 * `ComfyPool.PooledRpcs`, wrapped with `RpcGuards.RateLimit`,
 * `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`, `SubscribeLogs` with
 * `HostGuards.AdminBearerToken` in place of the bearer token) merged with
 * `ClusterRpcs.HostAllClusterRpcs` over `/rpc`, plus optional pinned
 * per-backend routes under `/backends/:backend/{rpc,images/:filename}`, pooled
 * `/images/:filename`, shared live `/previews/:promptId`, and operational
 * `/healthz` + `/readyz`.
 *
 * - **Explicit targeting:** callers send `x-comfy-backend` (via
 *   `PoolRouting.withBackend`) or connect to `/backends/:backend/rpc`.
 * - **Pluggable pooling & routing:** provide `ComfyBackends` (with optional
 *   `ComfyBackends.layerCircuitBreaker()`), `ComfyRouter` (defaults to
 *   `ComfyRouter.layerLeastLoaded()`), `PromptDirectory` (defaults to
 *   `PromptDirectory.layerMemory()`), `PoolHooks`, and `RpcGuards.RateLimit`
 *   layers from `effect-comfy/pool` and `effect-comfy`.
 * - **Zero backend leakage:** internal URLs, hostnames, ports, error bodies
 *   (`KeepErrorBodies = false`), and Python tracebacks (`KeepTracebacks = false`)
 *   never leave the host. Unauthenticated callers are refused before rate
 *   limiting or backend validation runs: a WebSocket upgrade with 401, never
 *   opened, and an HTTP call with `Unauthorized` (or 401, past 64 KiB).
 *
 * @since 0.0.3
 */
import { Array, Effect, Layer, Match, Option, Predicate, type Redacted, Result, Schema } from "effect"
import { Headers, HttpRouter, type HttpServerRequest, type HttpServerResponse } from "effect/http"
import type { CircuitBreaker } from "effect/persistence"
import { RpcGroup } from "effect/rpc"
import type * as ComfyHost from "../ComfyHost.ts"
import { SubscribeLogs } from "../ComfyRpcs.ts"
import * as HostCommon from "../internal/host.ts"
import { secureRandom } from "../internal/random.ts"
import type { ComfyBackends } from "../pool/ComfyBackends.ts"
import { PooledRpcs } from "../pool/ComfyPool.ts"
import { makeHandlers } from "../pool/internal/dispatch.ts"
import { isReadyBackend } from "../pool/internal/eligibility.ts"
import { canFailoverRead, runEffectWithFailover } from "../pool/internal/failover.ts"
import { type PoolDispatchConfig, resolvePoolRuntime } from "../pool/internal/runtime.ts"
import { locateImage, withCallBackend, withGuardedBackend } from "../pool/internal/scatter.ts"
import { runHook } from "../pool/PoolHooks.ts"
import * as PoolRouting from "../pool/PoolRouting.ts"
import { BackendId } from "../pool/PoolSchema.ts"
import * as RpcGuards from "../RpcGuards.ts"
import * as ClusterRpcs from "./ClusterRpcs.ts"
import * as HostGuards from "./HostGuards.ts"
import { makeClusterHandlers } from "./internal/clusterHandlers.ts"
import { internalsOf } from "../pool/internal/backendInternals.ts"

/**
 * `ComfyRpcs` as `MultiHost` serves it: `ComfyPool.PooledRpcs` behind
 * `RpcGuards.RateLimit`, `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`,
 * except `SubscribeLogs`, which `HostGuards.AdminBearerToken` guards in place
 * of `RpcGuards.BearerToken`: ComfyUI's log holds every prompt's text and the
 * server's paths, so with `cluster.adminToken` set only that token reads it.
 *
 * Middleware wraps from innermost to outermost, so runtime execution order is:
 * `HideDefects` → `BearerToken` → `RateLimit` → `Routing` → handler.
 * Unauthenticated callers fail with `Unauthorized`, and rate-limited callers
 * fail with `RateLimited`, before backend existence is checked.
 *
 * @since 0.0.3
 * @category groups
 */
export class MultiHostRpcs extends PooledRpcs.omit("SubscribeLogs")
  .middleware(RpcGuards.RateLimit)
  .middleware(RpcGuards.BearerToken)
  .middleware(RpcGuards.HideDefects)
  .merge(
    RpcGroup.make(SubscribeLogs)
      .middleware(PoolRouting.Routing)
      .middleware(RpcGuards.RateLimit)
      .middleware(HostGuards.AdminBearerToken)
      .middleware(RpcGuards.HideDefects)
  ) {}

/**
 * Full RPC group served on `MultiHost`'s `/rpc` endpoint when cluster
 * control-plane procedures are enabled (`options.cluster !== false`):
 * `MultiHostRpcs` merged with `ClusterRpcs.HostAllClusterRpcs` via
 * `RpcGroup.merge`, preserving distinct per-group middleware
 * (`RpcGuards.BearerToken` on read-only telemetry, `HostGuards.AdminBearerToken`
 * on admin mutations).
 *
 * @since 0.0.3
 * @category groups
 */
export class MultiHostClusterRpcs extends MultiHostRpcs.merge(ClusterRpcs.HostAllClusterRpcs) {}

/**
 * Options for `MultiHost.layer`.
 *
 * @since 0.0.3
 * @category models
 */
export interface Options extends ComfyHost.Options, PoolDispatchConfig {
  /**
   * Prefix for pinned per-backend WebSocket and image routes:
   * `GET <backendRoutes>/:backend/rpc` and
   * `GET <backendRoutes>/:backend/images/:filename`.
   *
   * Defaults to `"/backends"`. Set `false` to disable pinned routes.
   */
  readonly backendRoutes?: HttpRouter.PathInput | false | undefined
  /**
   * Controls whether `ClusterRpcs` and `ClusterAdminRpcs` are mounted onto
   * `/rpc` alongside `MultiHostRpcs`.
   *
   * - `true` or omitted (default): mounts both groups; admin RPCs accept the
   *   same bearer `token`.
   * - `{ adminToken }`: mounts both groups and requires `adminToken` for
   *   mutating admin procedures (`DrainBackend`, `UndrainBackend`,
   *   `ResetCircuit`); `adminToken` is also accepted on `/rpc` read procedures
   *   so a single admin credential can drive `ClusterControl` and `comfy backends`.
   * - `false`: serves only `MultiHostRpcs` on `/rpc`.
   * - `{ enabled: false, adminToken }`: as `false`, with `SubscribeLogs` still
   *   kept to `adminToken` (since 0.0.4).
   */
  readonly cluster?:
    | boolean
    | {
        /** Whether both groups are mounted; `true` when left out. */
        readonly enabled?: boolean | undefined
        readonly adminToken?: Redacted.Redacted | undefined
      }
    | undefined
  /**
   * Mounts unauthenticated `GET /healthz` and `GET /readyz` operational
   * endpoints emitting only aggregate backend counts. Defaults to `true`.
   */
  readonly healthEndpoints?: boolean | undefined
}

const BackendPathParam = Schema.Struct({ backend: Schema.NonEmptyString })
const BackendImagePathParams = Schema.Struct({
  backend: Schema.NonEmptyString,
  filename: Schema.NonEmptyString
})
const decodeBackendId = Schema.decodeUnknownOption(BackendId)

const adminBearerTokenLayer = (
  verify: (headers: Headers.Headers) => Effect.Effect<boolean>
): Layer.Layer<HostGuards.AdminBearerToken> =>
  Layer.succeed(
    HostGuards.AdminBearerToken,
    HostGuards.AdminBearerToken.of((effect, { headers }) =>
      Effect.flatMap(verify(headers), (ok) =>
        ok ? effect : Effect.fail(new RpcGuards.Unauthorized({ message: "missing or wrong admin bearer token" }))
      )
    )
  )

const mapPoolImageError = (error: { readonly _tag: "UnknownBackend" | "NoAvailableBackend" }) =>
  Match.valueTags(error, {
    UnknownBackend: () => HostCommon.textError("Not found", "NotFound"),
    NoAvailableBackend: () => HostCommon.textError("Service unavailable", "ServiceUnavailable")
  })

const serveBackendImage = (
  backends: ComfyBackends["Service"],
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  backendId: BackendId,
  request: HttpServerRequest.HttpServerRequest,
  filename: string
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  const ref = HostCommon.parseImageRef(request, filename)
  if (Result.isFailure(ref)) {
    return Effect.succeed(ref.failure)
  }
  return HostCommon.respondImage(
    withGuardedBackend(backends, breaker, backendId, (handle) => handle.procedures.GetImage(ref.success)),
    ref.success.filename,
    (error) => mapPoolImageError(error)
  )
}

/**
 * Adds the multi-backend `/rpc` route (including `ClusterRpcs` and
 * `ClusterAdminRpcs` unless `cluster: false`), optional pinned
 * `/backends/:backend/rpc` and `/backends/:backend/images/:filename` routes,
 * auth-gated `/images/:filename` and `/previews/:promptId` routes, and
 * operational `/healthz` + `/readyz` endpoints to the `HttpRouter`.
 *
 * Reads optional services via `Effect.serviceOption`:
 * - `PromptDirectory` (defaults to `PromptDirectory.layerMemory()`)
 * - `ComfyRouter` (defaults to `ComfyRouter.layerLeastLoaded()`)
 * - `RpcGuards.RateLimit` (opt-in RPC rate limiting via `RpcGuards.layerRateLimit`)
 * - `PoolHooks` (opt-in observability callbacks)
 *
 * Without a `PromptDirectory`, it uses the one `ComfyBackends` holds, and it
 * queues a prompt id through the pool's own gate, so every client of one
 * pool (`ComfyPool.layerClient`, `ComfyPool.layerComfyClient`,
 * `MultiHost.layer`, `ClusterClient.layerControl`) sends a prompt id to one
 * backend, once, whichever of them sends it.
 *
 * Uses only the `CircuitBreaker` attached when `ComfyBackends` was built
 * (`ComfyBackends.layerCircuitBreaker()`); one provided to this layer alone,
 * such as an app's own for its other calls, is ignored. Dies with
 * `ComfyConnection.InvalidOption` when `userdataBackend` names an unregistered
 * backend id, or `allowedOrigins`, `cookieName` or `maxBodySize` is invalid,
 * and with `IllegalArgumentError` when `token` (or `cluster.adminToken`) is.
 *
 * `cluster.adminToken` is accepted wherever `token` is: `/rpc`, the pinned
 * routes, `/images`, `/previews` and `POST sessionPath`, as a bearer token
 * or as the session cookie its login sets. Set, it is the only token that
 * opens `SubscribeLogs` and the mutating cluster procedures, on `/rpc` and
 * the pinned routes alike.
 *
 * @since 0.0.3
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyBackends> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const cluster = Predicate.isObject(options.cluster) ? options.cluster : undefined
      const clusterEnabled = options.cluster !== false && cluster?.enabled !== false
      const adminToken = cluster?.adminToken
      const setup = yield* HostCommon.prepareHostSetup(options, adminToken)
      const runtime = yield* resolvePoolRuntime(options)
      const { backends, breaker, directory, hooks, router, storage, userdataBackend } = runtime

      const handlers = makeHandlers(backends, directory, {
        storage,
        userdataBackend,
        router,
        breaker,
        hooks
      })
      const handlersLayer = MultiHostRpcs.toLayer(MultiHostRpcs.of(handlers)).pipe(Layer.provide(setup.handlerSafety))

      const adminBearerToken = adminBearerTokenLayer(setup.checkAdminRpc)
      const baseRpcLayers = Layer.mergeAll(
        handlersLayer,
        PoolRouting.layerRouting({ hasBackend: (id) => backends.has(id) }),
        setup.rateLimit,
        RpcGuards.layerHideDefects,
        setup.bearerToken,
        adminBearerToken,
        setup.serialization
      )

      const rpc = clusterEnabled
        ? setup
            .rpc(MultiHostClusterRpcs, options.path ?? "/rpc")
            .pipe(
              Layer.provide([
                baseRpcLayers,
                ClusterRpcs.HostAllClusterRpcs.toLayer(
                  ClusterRpcs.HostAllClusterRpcs.of(makeClusterHandlers(backends, directory, breaker))
                ).pipe(Layer.provide(setup.handlerSafety))
              ])
            )
        : setup.rpc(MultiHostRpcs, options.path ?? "/rpc").pipe(Layer.provide(baseRpcLayers))

      const images = HttpRouter.add(
        "GET",
        HostCommon.routePrefix(options.imagesPath ?? "/images", ":filename"),
        setup.withAuth(
          Effect.fnUntraced(function* (request) {
            const parsed = yield* Effect.option(HttpRouter.schemaPathParams(HostCommon.ImagePathParams))
            if (Option.isNone(parsed)) {
              return HostCommon.textError("Missing filename", "BadRequest")
            }
            const explicitRaw = Option.orElse(HostCommon.queryParam(request, "backend"), () =>
              Headers.get(request.headers, PoolRouting.backendHeader)
            )
            if (Option.isSome(explicitRaw)) {
              const decoded = decodeBackendId(explicitRaw.value)
              if (Option.isNone(decoded) || !(yield* backends.has(decoded.value))) {
                return HostCommon.textError("Not found", "NotFound")
              }
              return yield* serveBackendImage(backends, breaker, decoded.value, request, parsed.value.filename)
            }
            const ref = HostCommon.parseImageRef(request, parsed.value.filename)
            if (Result.isFailure(ref)) {
              return ref.failure
            }
            const fetchBytes =
              storage === "shared"
                ? Effect.gen(function* () {
                    const candidates = yield* router.route(
                      { procedure: "GetImage", kind: "read" },
                      yield* backends.snapshots
                    )
                    yield* runHook(hooks, (service) =>
                      service.onRouteDecision?.({
                        procedure: "GetImage",
                        backendId: candidates[0],
                        candidates,
                        pinned: false
                      })
                    )
                    return yield* runEffectWithFailover({
                      call: { procedure: "GetImage" },
                      candidates,
                      breaker,
                      circuitKeyFor: (id) => internalsOf(backends).circuitKeyFor(id),
                      shouldFailover: (error) => canFailoverRead(error),
                      hooks,
                      run: (id) => withCallBackend(backends, id, (handle) => handle.procedures.GetImage(ref.success))
                    })
                  })
                : locateImage(backends, directory, ref.success, breaker)

            return yield* HostCommon.respondImage(fetchBytes, ref.success.filename, (error) => mapPoolImageError(error))
          })
        )
      )

      const livePreviews = HostCommon.previewsRoute(options.previewsPath, setup.withAuth, (promptId) =>
        backends.preview(promptId)
      )

      const health =
        options.healthEndpoints === false
          ? Layer.empty
          : HostCommon.layerHealthEndpoints(
              Effect.map(backends.snapshots, (snaps) => ({
                ready: Array.countBy(snaps, (snap) => isReadyBackend(snap)),
                total: snaps.length
              }))
            )

      const backendPrefix = options.backendRoutes === undefined ? "/backends" : options.backendRoutes
      if (backendPrefix === false) {
        return Layer.mergeAll(rpc, images, livePreviews, health, setup.sessionLayer)
      }

      const random = yield* secureRandom
      // Server-only random header name so a client on a pinned route cannot
      // spoof or override the URL's backend via per-request RPC headers.
      const pinnedHeader = `x-comfy-pin-${yield* random.uuidV4()}`

      const pinnedRpc = setup
        .rpc(
          MultiHostRpcs,
          HostCommon.routePrefix(backendPrefix, ":backend/rpc"),
          Effect.fnUntraced(function* (request) {
            const params = yield* Effect.option(HttpRouter.schemaPathParams(BackendPathParam))
            const raw = Option.match(params, { onNone: () => "", onSome: (found) => found.backend })
            return request.modify({ headers: Headers.set(request.headers, pinnedHeader, raw) })
          })
        )
        .pipe(
          Layer.provide([
            handlersLayer,
            PoolRouting.layerRouting({ hasBackend: (id) => backends.has(id), pinnedHeader }),
            setup.rateLimit,
            RpcGuards.layerHideDefects,
            setup.bearerToken,
            adminBearerToken,
            setup.serialization
          ])
        )

      const pinnedImages = HttpRouter.add(
        "GET",
        HostCommon.routePrefix(backendPrefix, ":backend/images/:filename"),
        setup.withAuth(
          Effect.fnUntraced(function* (request) {
            const parsed = yield* Effect.option(HttpRouter.schemaPathParams(BackendImagePathParams))
            if (Option.isNone(parsed)) {
              return HostCommon.textError("Missing backend or filename", "BadRequest")
            }
            const decoded = decodeBackendId(parsed.value.backend)
            if (Option.isNone(decoded) || !(yield* backends.has(decoded.value))) {
              return HostCommon.textError("Not found", "NotFound")
            }
            return yield* serveBackendImage(backends, breaker, decoded.value, request, parsed.value.filename)
          })
        )
      )

      return Layer.mergeAll(rpc, images, livePreviews, health, setup.sessionLayer, pinnedRpc, pinnedImages)
    })
  ).pipe(Layer.provide(HostCommon.layerCrypto))
