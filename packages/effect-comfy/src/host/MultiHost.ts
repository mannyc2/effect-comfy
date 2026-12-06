/**
 * Multi-backend ComfyUI RPC and media host.
 *
 * Serves `MultiHostRpcs` (all 28 `ComfyRpcs` procedures wrapped with
 * `HostGuards.Routing`, `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`)
 * merged with `ClusterRpcs.HostAllClusterRpcs` over `/rpc`, plus optional
 * pinned per-backend WebSocket and image routes under
 * `/backends/:backend/{rpc,images/:filename}`, pooled `/images/:filename`,
 * shared live `/previews/:promptId`, and operational `/healthz` + `/readyz`.
 *
 * - **Explicit targeting:** callers send `x-comfy-backend` (via
 *   `ComfyClient.withBackend`) or connect to `/backends/:backend/rpc`.
 * - **Pluggable pooled routing:** provide a `ComfyRouter` layer
 *   (`ComfyRouter.layerLeastLoaded`, `ComfyRouter.layerRoundRobin`,
 *   `ComfyRouter.layerConsistentHash`, `ComfyRouter.layerCapabilityFilter`, or
 *   custom); defaults to `ComfyRouter.layerLeastLoaded()`. Unscoped
 *   `QueuePrompt`, `Run`, and `RunTemplate` atomically check `PromptDirectory`
 *   (guaranteeing at-most-once `promptId` queueing across retries) and claim an
 *   `inFlight` slot on the chosen backend (preventing thundering-herd pile-ups).
 * - **Opt-in circuit breaking, rate limiting & safe failover:** provide
 *   `ComfyBackends.layerCircuitBreaker()` (or any `CircuitBreaker` layer) to
 *   guard backend calls with domain-aware classification and `ExecutionPlan`
 *   failover (reads on transient failures; writes strictly pre-dispatch only),
 *   and `HostGuards.layerRateLimit(...)` to enforce bounded request rates.
 * - **Explicit scoping for destructive/ambiguous calls:** against a pool with
 *   more than one backend, unscoped `ClearQueue`, `ClearHistory`, `FreeMemory`,
 *   `Interrupt` (without `promptId`), `GetSystemStats`, and local `*Workflow*`
 *   calls fail with a self-describing `HostError.BackendRequired` carrying
 *   `availableBackends`. A 1-backend pool routes them unambiguously.
 * - **Zero backend leakage:** internal URLs, hostnames, ports, error bodies
 *   (`KeepErrorBodies = false`), and Python tracebacks (`KeepTracebacks = false`)
 *   never leave the host. Unauthenticated callers always fail with
 *   `Unauthorized` before backend names are validated.
 *
 * @since 0.0.3
 */
import { Context, Effect, Formatter, Layer, Match, Option, type Redacted, Result, Schema } from "effect"
import { Digest } from "effect/crypto"
import { Headers, HttpRouter, type HttpServerRequest, type HttpServerResponse } from "effect/http"
import { CircuitBreaker } from "effect/persistence"
import { Reactivity } from "effect/reactivity"
import { backendHeader } from "../ComfyClient.ts"
import * as ComfyConnection from "../ComfyConnection.ts"
import * as ComfyHost from "../ComfyHost.ts"
import { ComfyRpcs } from "../ComfyRpcs.ts"
import * as HostCommon from "../internal/host.ts"
import * as ComfyHttp from "../internal/http.ts"
import * as Prompts from "../internal/prompts.ts"
import { secureRandom } from "../internal/random.ts"
import { makeVerifier } from "../internal/tokenAuth.ts"
import * as RpcGuards from "../RpcGuards.ts"
import * as ClusterRpcs from "./ClusterRpcs.ts"
import { ComfyBackends } from "./ComfyBackends.ts"
import * as ComfyRouter from "./ComfyRouter.ts"
import * as HostGuards from "./HostGuards.ts"
import { HostHooks, runHook } from "./internal/hooks.ts"
import { BackendId, type StorageMode } from "./HostSchema.ts"
import * as PromptDirectory from "./PromptDirectory.ts"
import { makeClusterHandlers } from "./internal/clusterHandlers.ts"
import { makeHandlers } from "./internal/dispatch.ts"
import { canFailoverRead, runEffectWithFailover } from "./internal/failover.ts"
import { layerHealthEndpoints } from "./internal/httpRoutes.ts"
import { locateImage, withBackend, withGuardedBackend } from "./internal/scatter.ts"

/**
 * `ComfyRpcs` as `MultiHost` serves it: behind `HostGuards.Routing` (which
 * validates routing headers and carries typed `HostError`s on the wire),
 * `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`.
 *
 * Middleware wraps from innermost to outermost, so runtime execution order is:
 * `HideDefects` → `BearerToken` → `Routing` → handler. Unauthenticated callers
 * always receive `Unauthorized` before backend existence is checked.
 *
 * @since 0.0.3
 * @category groups
 */
export class MultiHostRpcs extends ComfyRpcs.middleware(HostGuards.Routing)
  .middleware(RpcGuards.BearerToken)
  .middleware(RpcGuards.HideDefects) {}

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
export interface Options extends ComfyHost.Options {
  /**
   * Whether backends have independent local disks (`"local"`, default) or
   * share input/output/userdata storage (`"shared"`).
   */
  readonly storage?: StorageMode | undefined
  /**
   * Which backend handles unscoped userdata procedures (`ListWorkflows`,
   * `GetWorkflow`, `SaveWorkflow`, `MoveWorkflow`, `DeleteWorkflow`) when
   * serving multiple backends.
   *
   * Pass a registered `BackendId`, `"shared"` when backends share userdata
   * storage, or omit to require `x-comfy-backend` (in `storage: "shared"`,
   * unscoped userdata defaults to `"shared"`).
   */
  readonly userdataBackend?: BackendId | "shared" | undefined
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
   */
  readonly cluster?: boolean | { readonly adminToken?: Redacted.Redacted | undefined } | undefined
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
    (error) =>
      Match.valueTags(error, {
        UnknownBackend: () => HostCommon.textError("Not found", "NotFound"),
        NoAvailableBackend: () => HostCommon.textError("Service unavailable", "ServiceUnavailable")
      })
  )
}

/**
 * Adds the multi-backend `/rpc` WebSocket route (including `ClusterRpcs` and
 * `ClusterAdminRpcs` unless `cluster: false`), optional pinned
 * `/backends/:backend/rpc` and `/backends/:backend/images/:filename` routes,
 * auth-gated `/images/:filename` and `/previews/:promptId` routes, and
 * operational `/healthz` + `/readyz` endpoints to the `HttpRouter`.
 *
 * Reads optional services via `Effect.serviceOption`:
 * - `PromptDirectory` (defaults to `PromptDirectory.layerMemory()`)
 * - `ComfyRouter` (defaults to `ComfyRouter.layerLeastLoaded()`)
 * - `CircuitBreaker.CircuitBreaker` (opt-in; also adopted from `ComfyBackends`
 *   if provided there, and linked back to `ComfyBackends` if provided here)
 * - `HostGuards.RateLimit` (opt-in RPC rate limiting via `HostGuards.layerRateLimit`)
 * - `HostHooks` (opt-in observability callbacks)
 * - `Reactivity` (opt-in cache invalidation)
 *
 * Dies with `ComfyConnection.InvalidOption` when `userdataBackend` names an
 * unregistered backend id, or with `IllegalArgumentError` when `token` (or
 * `cluster.adminToken`) is invalid.
 *
 * @since 0.0.3
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyBackends> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const verifier = yield* makeVerifier(options.token)
      const allowedOrigins = yield* HostCommon.normalizeAllowedOrigins(options.allowedOrigins)
      const backends = yield* ComfyBackends
      const existingDirectory = yield* Effect.serviceOption(PromptDirectory.PromptDirectory)
      const directory = Option.isSome(existingDirectory)
        ? existingDirectory.value
        : Context.get(yield* Layer.build(PromptDirectory.layerMemory()), PromptDirectory.PromptDirectory)
      const existingRouter = yield* Effect.serviceOption(ComfyRouter.ComfyRouter)
      const router = Option.isSome(existingRouter)
        ? existingRouter.value
        : Context.get(yield* Layer.build(ComfyRouter.layerLeastLoaded()), ComfyRouter.ComfyRouter)
      const hooks = yield* Effect.serviceOption(HostHooks)
      const localBreaker = yield* Effect.serviceOption(CircuitBreaker.CircuitBreaker)
      const poolBreaker = yield* backends.circuitBreaker
      const breaker = Option.orElse(localBreaker, () => poolBreaker)
      if (Option.isSome(localBreaker)) {
        yield* backends.attachCircuitBreaker(localBreaker.value)
      }
      const reactivity = yield* Effect.serviceOption(Reactivity.Reactivity)
      const storage: StorageMode = options.storage ?? "local"

      if (
        options.userdataBackend !== undefined &&
        options.userdataBackend !== "shared" &&
        !(yield* backends.has(options.userdataBackend))
      ) {
        return yield* Effect.die(
          new ComfyConnection.InvalidOption({
            option: "userdataBackend",
            value: Formatter.format(options.userdataBackend),
            expected: 'a registered BackendId or "shared"'
          })
        )
      }

      const cookieName = options.cookieName ?? ComfyHost.defaultCookieName
      const cookieAuth = options.cookieAuth !== false
      const protocol = options.protocol ?? "websocket"
      const serialization = options.serialization ?? HostCommon.defaultSerialization(protocol)
      const withAuth = HostCommon.withAuth(verifier.checkBearerOrCookie, cookieName)
      const checkUserRpc = cookieAuth
        ? (headers: Headers.Headers) => verifier.checkBearerOrCookie(headers, cookieName)
        : verifier.checkBearer
      const bearerToken = HostCommon.bearerTokenLayer(checkUserRpc)
      const handlers = yield* makeHandlers(backends, directory, reactivity, {
        storage,
        userdataBackend: options.userdataBackend,
        router,
        breaker,
        hooks
      })

      const handlersLayer = MultiHostRpcs.toLayer(MultiHostRpcs.of(handlers)).pipe(
        Layer.provide([
          Layer.succeed(ComfyHttp.KeepErrorBodies, false),
          Layer.succeed(Prompts.KeepTracebacks, false),
          Layer.succeed(Prompts.CallerGone, (cause) => HostCommon.callerGone(cause))
        ])
      )

      const clusterEnabled = options.cluster !== false
      const adminTokenOption = typeof options.cluster === "object" ? options.cluster.adminToken : undefined
      const adminVerifier = adminTokenOption !== undefined ? yield* makeVerifier(adminTokenOption) : undefined
      const checkAdminRpc =
        adminVerifier === undefined
          ? checkUserRpc
          : cookieAuth
            ? (headers: Headers.Headers) => adminVerifier.checkBearerOrCookie(headers, cookieName)
            : adminVerifier.checkBearer
      // When a separate adminToken is configured, allow it as a superset for
      // read-only /rpc procedures too so a single admin token can drive
      // ClusterControl and `comfy backends` while regular tokens stay denied
      // on ClusterAdminRpcs.
      const rpcBearerToken =
        clusterEnabled && adminVerifier !== undefined
          ? HostCommon.bearerTokenLayer((headers) =>
              Effect.flatMap(checkUserRpc(headers), (ok) => (ok ? Effect.succeed(true) : checkAdminRpc(headers)))
            )
          : bearerToken

      const baseRpcLayers = Layer.mergeAll(
        handlersLayer,
        HostGuards.layerRouting({ hasBackend: (id) => backends.has(id) }),
        RpcGuards.layerHideDefects,
        rpcBearerToken,
        serialization
      )

      const rpc = clusterEnabled
        ? HostCommon.rpcRoute({
            group: MultiHostClusterRpcs,
            path: options.path ?? "/rpc",
            protocol,
            allowedOrigins
          }).pipe(
            Layer.provide([
              baseRpcLayers,
              ClusterRpcs.HostAllClusterRpcs.toLayer(
                ClusterRpcs.HostAllClusterRpcs.of(makeClusterHandlers(backends, directory, reactivity, breaker))
              ).pipe(Layer.provide(Layer.succeed(ComfyHttp.KeepErrorBodies, false))),
              adminBearerTokenLayer(checkAdminRpc)
            ])
          )
        : HostCommon.rpcRoute({
            group: MultiHostRpcs,
            path: options.path ?? "/rpc",
            protocol,
            allowedOrigins
          }).pipe(Layer.provide(baseRpcLayers))

      const images = HttpRouter.add(
        "GET",
        HostCommon.routePrefix(options.imagesPath ?? "/images", ":filename"),
        withAuth(
          Effect.fnUntraced(function* (request) {
            const parsed = yield* Effect.option(HttpRouter.schemaPathParams(HostCommon.ImagePathParams))
            if (Option.isNone(parsed)) {
              return HostCommon.textError("Missing filename", "BadRequest")
            }
            const explicitRaw = Option.orElse(HostCommon.queryParam(request, "backend"), () =>
              Headers.get(request.headers, backendHeader)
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
                    return yield* runEffectWithFailover(
                      candidates,
                      breaker,
                      (id) => backends.circuitKeyFor(id),
                      (error) => canFailoverRead(error),
                      hooks,
                      (id) => withBackend(backends, id, (handle) => handle.procedures.GetImage(ref.success))
                    )
                  })
                : locateImage(backends, directory, ref.success, breaker)

            return yield* HostCommon.respondImage(fetchBytes, ref.success.filename, (error) =>
              Match.valueTags(error, {
                UnknownBackend: () => HostCommon.textError("Not found", "NotFound"),
                NoAvailableBackend: () => HostCommon.textError("Service unavailable", "ServiceUnavailable")
              })
            )
          })
        )
      )

      const livePreviews = HostCommon.previewsRoute(options.previewsPath, withAuth, (promptId) =>
        backends.preview(promptId)
      )

      const health = options.healthEndpoints === false ? Layer.empty : layerHealthEndpoints(backends)

      const sessionCredentials: ReadonlyArray<HostCommon.SessionCredential> = [
        { token: options.token, checkBearer: verifier.checkBearer, checkRaw: verifier.checkRaw },
        ...(adminTokenOption !== undefined && adminVerifier !== undefined
          ? [{ token: adminTokenOption, checkBearer: adminVerifier.checkBearer, checkRaw: adminVerifier.checkRaw }]
          : [])
      ]
      const session =
        options.sessionPath === undefined
          ? Layer.empty
          : HostCommon.sessionRoutes({
              path: options.sessionPath,
              cookieName,
              allowedOrigins,
              credentials: sessionCredentials
            })

      const backendPrefix = options.backendRoutes === undefined ? "/backends" : options.backendRoutes
      if (backendPrefix === false) {
        return Layer.mergeAll(rpc, images, livePreviews, health, session)
      }

      const random = yield* secureRandom
      // Server-only random header name so a client on a pinned WebSocket or HTTP
      // route cannot spoof or override the URL's backend via per-request RPC headers.
      const pinnedHeader = `x-comfy-pin-${yield* random.uuidV4()}`

      const pinnedRpc = HostCommon.rpcRoute({
        group: MultiHostRpcs,
        path: HostCommon.routePrefix(backendPrefix, ":backend/rpc"),
        protocol,
        allowedOrigins,
        transformRequest: Effect.fnUntraced(function* (request) {
          const params = yield* Effect.option(HttpRouter.schemaPathParams(BackendPathParam))
          const raw = Option.match(params, { onNone: () => "", onSome: (found) => found.backend })
          return request.modify({ headers: Headers.set(request.headers, pinnedHeader, raw) })
        })
      }).pipe(
        Layer.provide([
          handlersLayer,
          HostGuards.layerRouting({ hasBackend: (id) => backends.has(id), pinnedHeader }),
          RpcGuards.layerHideDefects,
          bearerToken,
          serialization
        ])
      )

      const pinnedImages = HttpRouter.add(
        "GET",
        HostCommon.routePrefix(backendPrefix, ":backend/images/:filename"),
        withAuth(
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

      return Layer.mergeAll(rpc, images, livePreviews, health, session, pinnedRpc, pinnedImages)
    })
  ).pipe(Layer.provide(Digest.layerWebCrypto))
