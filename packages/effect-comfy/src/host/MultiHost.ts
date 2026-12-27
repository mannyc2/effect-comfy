/**
 * Thin multi-backend HTTP/WebSocket RPC and media host layered over
 * `effect-comfy/pool`.
 *
 * Serves `MultiHostRpcs` (every `ComfyRpcs` procedure via
 * `ComfyPool.PooledRpcs`, wrapped with `RpcGuards.RateLimit`,
 * `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`) merged with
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
import { Array, Effect, Layer, Option, Predicate, Schema } from "effect"
import { Headers, HttpRouter, type HttpServerRequest } from "effect/http"
import type * as ComfyHost from "../ComfyHost.ts"
import type { ComfyRequestError } from "../ComfyError.ts"
import * as CheckOption from "../internal/checkOption.ts"
import * as HostCommon from "../internal/host.ts"
import { secureRandom } from "../internal/random.ts"
import type { ComfyBackends } from "../pool/ComfyBackends.ts"
import { makeHandlers } from "../pool/internal/dispatch.ts"
import { isReadyBackend } from "../pool/internal/eligibility.ts"
import { PooledHostRpcs } from "../pool/internal/hostRpcs.ts"
import { type PoolDispatchConfig, resolvePoolRuntime } from "../pool/internal/runtime.ts"
import { type PoolError, toComfyRequestError } from "../pool/PoolError.ts"
import * as PoolRouting from "../pool/PoolRouting.ts"
import { BackendId } from "../pool/PoolSchema.ts"
import * as RpcGuards from "../RpcGuards.ts"
import * as ClusterRpcs from "./ClusterRpcs.ts"
import { makeClusterHandlers } from "./internal/clusterHandlers.ts"

/**
 * `ComfyRpcs` as `MultiHost` serves it: `ComfyPool.PooledRpcs` behind
 * `RpcGuards.RateLimit`, `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`.
 *
 * Middleware wraps from innermost to outermost, so runtime execution order is:
 * `HideDefects` → `BearerToken` → `RateLimit` → `Routing` → handler.
 * Unauthenticated callers fail with `Unauthorized`, and rate-limited callers
 * fail with `RateLimited`, before backend existence is checked.
 *
 * @since 0.0.3
 * @category groups
 */
export class MultiHostRpcs extends PooledHostRpcs {}

/**
 * Full RPC group served on `MultiHost`'s `/rpc` endpoint when cluster
 * control-plane procedures are enabled (`options.cluster !== false`):
 * `MultiHostRpcs` merged with `ClusterRpcs.HostAllClusterRpcs`, which has no
 * `RpcGuards.RateLimit`.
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
   * Whether `ClusterRpcs` and `ClusterAdminRpcs` are served on `/rpc` besides
   * `MultiHostRpcs`. Defaults to `true`.
   *
   * With an `adminToken`, only it makes the calls that change the pool
   * (`DrainBackend`, `UndrainBackend`, `ResetCircuit`). It makes the others too,
   * so one credential drives `ClusterControl` and `comfy backends`.
   */
  readonly cluster?: boolean | undefined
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

// A pool's own errors, as the responses of an image's route.
const respondPoolErrors = (image: Effect.Effect<Uint8Array, ComfyRequestError | PoolError>) =>
  Effect.catchTags(image, {
    BackendRequired: () =>
      Effect.fail(
        HostCommon.textError("Several backends have a file of this name: say which with ?backend=", "BadRequest")
      ),
    UnknownBackend: () => Effect.fail(HostCommon.textError("Not found", "NotFound")),
    NoAvailableBackend: () => Effect.fail(HostCommon.textError("Service unavailable", "ServiceUnavailable")),
    UploadNotCopied: (error) => Effect.fail(toComfyRequestError(error))
  })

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
 * `MultiHost.layer`, `ClusterControl.layer`) sends a prompt id to one
 * backend, once, whichever of them sends it.
 *
 * Uses only the `CircuitBreaker` attached when `ComfyBackends` was built
 * (`ComfyBackends.layerCircuitBreaker()`); one provided to this layer alone,
 * such as an app's own for its other calls, is ignored. Dies with
 * `ComfyConnection.InvalidOption` when `userdataBackend` names an unregistered
 * backend id, or `allowedOrigins`, `cookieName` or `maxBodySize` is invalid,
 * and with `IllegalArgumentError` when `token` or `adminToken` is.
 *
 * `adminToken` is accepted wherever `token` is: `/rpc`, the pinned
 * routes, `/images`, `/previews` and `POST sessionPath`, as a bearer token
 * or as the session cookie its login sets. Set, it is the only token for the
 * calls that are the admin's (`RpcGuards.Access`): `SubscribeLogs` and those
 * that change the pool, on `/rpc` and the pinned routes alike.
 *
 * @since 0.0.3
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyBackends> =>
  Layer.unwrap(
    Effect.gen(function* () {
      // Until 0.0.13 it held the admin token: ignored, every user could drain the pool.
      if (Predicate.isObject(options.cluster)) {
        return yield* CheckOption.invalid(
          "cluster",
          "an object",
          "true or false (`adminToken` is the host's own option)"
        )
      }
      const setup = yield* HostCommon.prepareHostSetup(options)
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

      const rpcLayers = (pinnedHeader?: string) =>
        Layer.mergeAll(
          handlersLayer,
          PoolRouting.layerRouting({ hasBackend: (id) => backends.has(id), pinnedHeader }),
          setup.rateLimit,
          RpcGuards.layerHideDefects,
          setup.bearerToken,
          setup.serialization
        )

      const rpc =
        options.cluster === false
          ? setup.rpc(MultiHostRpcs, options.path ?? "/rpc").pipe(Layer.provide(rpcLayers()))
          : setup
              .rpc(MultiHostClusterRpcs, options.path ?? "/rpc")
              .pipe(
                Layer.provide([
                  rpcLayers(),
                  ClusterRpcs.HostAllClusterRpcs.toLayer(
                    ClusterRpcs.HostAllClusterRpcs.of(makeClusterHandlers(backends, directory, breaker))
                  ).pipe(Layer.provide(setup.handlerSafety))
                ])
              )

      // The image from the backend a caller names, or as `GetImage` finds it.
      const respondImage = (
        request: HttpServerRequest.HttpServerRequest,
        filename: string,
        named: Option.Option<string>
      ) => {
        const backendId = Option.flatMap(named, (id) => decodeBackendId(id))
        return Option.isSome(named) && Option.isNone(backendId)
          ? Effect.succeed(HostCommon.textError("Not found", "NotFound"))
          : setup.respondImage(request, filename, (ref) =>
              handlers.GetImage(ref).pipe(
                Effect.provideService(PoolRouting.RoutingContext, {
                  backendId,
                  tags: [],
                  affinityKey: Option.none()
                }),
                respondPoolErrors
              )
            )
      }

      const images = HttpRouter.add(
        "GET",
        HostCommon.routePrefix(options.imagesPath ?? "/images", ":filename"),
        setup.withAuth(
          Effect.fnUntraced(function* (request) {
            const parsed = yield* Effect.option(HttpRouter.schemaPathParams(HostCommon.ImagePathParams))
            if (Option.isNone(parsed)) {
              return HostCommon.textError("Missing filename", "BadRequest")
            }
            const named = Option.orElse(HostCommon.queryParam(request, "backend"), () =>
              Headers.get(request.headers, PoolRouting.backendHeader)
            )
            return yield* respondImage(request, parsed.value.filename, named)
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
        .pipe(Layer.provide(rpcLayers(pinnedHeader)))

      const pinnedImages = HttpRouter.add(
        "GET",
        HostCommon.routePrefix(backendPrefix, ":backend/images/:filename"),
        setup.withAuth(
          Effect.fnUntraced(function* (request) {
            const parsed = yield* Effect.option(HttpRouter.schemaPathParams(BackendImagePathParams))
            if (Option.isNone(parsed)) {
              return HostCommon.textError("Missing backend or filename", "BadRequest")
            }
            return yield* respondImage(request, parsed.value.filename, Option.some(parsed.value.backend))
          })
        )
      )

      return Layer.mergeAll(rpc, images, livePreviews, health, setup.sessionLayer, pinnedRpc, pinnedImages)
    })
  ).pipe(Layer.provide(HostCommon.layerCrypto))
