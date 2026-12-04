/**
 * Multi-backend ComfyUI RPC and media host.
 *
 * Serves `MultiHostRpcs` (all 28 `ComfyRpcs` procedures wrapped with
 * `HostGuards.Routing`, `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`)
 * over `/rpc`, plus optional pinned per-backend WebSocket and image routes
 * under `/backends/:backend/{rpc,images/:filename}`, pooled `/images/:filename`,
 * and shared live `/previews/:promptId`.
 *
 * - **Explicit targeting:** callers send `x-comfy-backend` (via
 *   `ComfyClient.withBackend`) or connect to `/backends/:backend/rpc`.
 * - **Pooled routing:** unscoped `QueuePrompt`, `Run`, and `RunTemplate`
 *   atomically check `PromptDirectory` (guaranteeing at-most-once `promptId`
 *   queueing across retries) and claim an `inFlight` slot on an eligible
 *   backend (preventing thundering-herd pile-ups).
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
import { Context, Effect, Formatter, Layer, Option, Result, Schema } from "effect"
import { Digest } from "effect/crypto"
import { Headers, HttpRouter, HttpServerRequest, type HttpServerResponse } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { RpcSerialization, RpcServer } from "effect/rpc"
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
import { ComfyBackends } from "./ComfyBackends.ts"
import * as HostGuards from "./HostGuards.ts"
import { BackendId, type StorageMode } from "./HostSchema.ts"
import * as PromptDirectory from "./PromptDirectory.ts"
import { makeHandlers } from "./internal/dispatch.ts"
import { locateImage, withBackend } from "./internal/scatter.ts"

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
}

const BackendPathParam = Schema.Struct({ backend: Schema.NonEmptyString })
const BackendImagePathParams = Schema.Struct({
  backend: Schema.NonEmptyString,
  filename: Schema.NonEmptyString
})
const decodeBackendId = Schema.decodeUnknownOption(BackendId)

const serveBackendImage = (
  backends: ComfyBackends["Service"],
  backendId: BackendId,
  request: HttpServerRequest.HttpServerRequest,
  filename: string
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  const ref = HostCommon.parseImageRef(request, filename)
  if (Result.isFailure(ref)) {
    return Effect.succeed(ref.failure)
  }
  return withBackend(backends, backendId, (handle) => handle.procedures.GetImage(ref.success)).pipe(
    Effect.provideService(ComfyHttp.KeepErrorBodies, false),
    Effect.map((bytes) => HostCommon.imageSuccessResponse(bytes, ref.success.filename)),
    Effect.catchTags({
      UnknownBackend: () => Effect.succeed(HostCommon.textError("Not found", "NotFound")),
      ComfyRequestError: (error) => Effect.succeed(HostCommon.imageErrorResponse(error))
    })
  )
}

/**
 * Adds the multi-backend `/rpc` WebSocket route, optional pinned
 * `/backends/:backend/rpc` and `/backends/:backend/images/:filename` routes,
 * and auth-gated `/images/:filename` and `/previews/:promptId` routes to the
 * `HttpRouter`.
 *
 * Uses a `PromptDirectory` from context when provided, or a default
 * `PromptDirectory.layerMemory()` otherwise.
 *
 * Dies with `ComfyConnection.InvalidOption` when `userdataBackend` names an
 * unregistered backend id, or with `IllegalArgumentError` when `token` is
 * invalid.
 *
 * @since 0.0.3
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyBackends> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { checkBearer, checkBearerOrCookie } = yield* makeVerifier(options.token)
      const backends = yield* ComfyBackends
      const existingDirectory = yield* Effect.serviceOption(PromptDirectory.PromptDirectory)
      const directory = Option.isSome(existingDirectory)
        ? existingDirectory.value
        : Context.get(yield* Layer.build(PromptDirectory.layerMemory()), PromptDirectory.PromptDirectory)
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
      const withAuth = HostCommon.withAuth(checkBearerOrCookie, cookieName)
      const bearerToken = HostCommon.bearerTokenLayer(checkBearer)
      const serialization = options.serialization ?? RpcSerialization.layerJson
      const handlers = yield* makeHandlers(backends, directory, reactivity, {
        storage,
        userdataBackend: options.userdataBackend
      })

      const handlersLayer = MultiHostRpcs.toLayer(MultiHostRpcs.of(handlers)).pipe(
        Layer.provide([
          Layer.succeed(ComfyHttp.KeepErrorBodies, false),
          Layer.succeed(Prompts.KeepTracebacks, false),
          Layer.succeed(Prompts.CallerGone, (cause) => HostCommon.callerGone(cause))
        ])
      )

      const rpc = RpcServer.layerHttp({
        group: MultiHostRpcs,
        path: options.path ?? "/rpc",
        protocol: "websocket",
        disableFatalDefects: true
      }).pipe(
        Layer.provide([
          handlersLayer,
          HostGuards.layerRouting({ hasBackend: (id) => backends.has(id) }),
          RpcGuards.layerHideDefects,
          bearerToken,
          serialization
        ])
      )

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
              return yield* serveBackendImage(backends, decoded.value, request, parsed.value.filename)
            }
            const ref = HostCommon.parseImageRef(request, parsed.value.filename)
            if (Result.isFailure(ref)) {
              return ref.failure
            }
            const fetchBytes =
              storage === "shared"
                ? Effect.scoped(
                    Effect.flatMap(backends.acquireEligible(), (id) =>
                      withBackend(backends, id, (handle) => handle.procedures.GetImage(ref.success))
                    )
                  )
                : locateImage(backends, directory, ref.success)

            return yield* fetchBytes.pipe(
              Effect.provideService(ComfyHttp.KeepErrorBodies, false),
              Effect.map((bytes) => HostCommon.imageSuccessResponse(bytes, ref.success.filename)),
              Effect.catchTags({
                UnknownBackend: () => Effect.succeed(HostCommon.textError("Not found", "NotFound")),
                NoAvailableBackend: () =>
                  Effect.succeed(HostCommon.textError("Service unavailable", "ServiceUnavailable")),
                ComfyRequestError: (error) => Effect.succeed(HostCommon.imageErrorResponse(error))
              })
            )
          })
        )
      )

      const livePreviews = HttpRouter.add(
        "GET",
        HostCommon.routePrefix(options.previewsPath ?? "/previews", ":promptId"),
        withAuth(() =>
          Effect.gen(function* () {
            const parsed = yield* Effect.option(HttpRouter.schemaPathParams(HostCommon.PreviewPathParams))
            if (Option.isNone(parsed)) {
              return HostCommon.textError("Not found", "NotFound")
            }
            return HostCommon.previewResponse(yield* backends.preview(parsed.value.promptId))
          })
        )
      )

      const backendPrefix = options.backendRoutes === undefined ? "/backends" : options.backendRoutes
      if (backendPrefix === false) {
        return Layer.mergeAll(rpc, images, livePreviews)
      }

      const random = yield* secureRandom
      // Server-only random header name so a client on a pinned WebSocket
      // cannot spoof or override the URL's backend via per-request RPC headers.
      const pinnedHeader = `x-comfy-pin-${yield* random.uuidV4()}`

      const pinnedRpc = Layer.effectDiscard(
        Effect.gen(function* () {
          const router = yield* HttpRouter.HttpRouter
          const httpEffect = yield* RpcServer.toHttpEffectWebsocket(MultiHostRpcs, { disableFatalDefects: true })
          yield* router.add(
            "GET",
            HostCommon.routePrefix(backendPrefix, ":backend/rpc"),
            Effect.gen(function* () {
              const request = yield* HttpServerRequest.HttpServerRequest
              const params = yield* Effect.option(HttpRouter.schemaPathParams(BackendPathParam))
              const raw = Option.match(params, { onNone: () => "", onSome: (found) => found.backend })
              const headers = Headers.set(Headers.remove(request.headers, pinnedHeader), pinnedHeader, raw)
              return yield* Effect.provideService(
                httpEffect,
                HttpServerRequest.HttpServerRequest,
                request.modify({ headers })
              )
            })
          )
        })
      ).pipe(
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
              return HostCommon.textError("Bad request", "BadRequest")
            }
            const decoded = decodeBackendId(parsed.value.backend)
            if (Option.isNone(decoded) || !(yield* backends.has(decoded.value))) {
              return HostCommon.textError("Not found", "NotFound")
            }
            return yield* serveBackendImage(backends, decoded.value, request, parsed.value.filename)
          })
        )
      )

      return Layer.mergeAll(rpc, pinnedRpc, images, pinnedImages, livePreviews)
    })
  ).pipe(Layer.provide(Digest.layerWebCrypto))
