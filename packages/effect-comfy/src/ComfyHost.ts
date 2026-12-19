/**
 * Serves `ComfyRpcs` over a WebSocket (or HTTP) and exposes auth-gated image
 * and live preview routes so other processes (a frontend, a remote CLI,
 * `ComfyClient.layerRemote`) can call ComfyUI through this one.
 *
 * Every RPC call needs `authorization: Bearer <token>`, optional
 * `RpcGuards.RateLimit` is enforced when provided in context, and a defect
 * reaches the caller as "Internal error" (see `RpcGuards`) and fails only the
 * call it happened in. An `ErrorStatus` reaches the caller without ComfyUI's
 * `body`, which can name ComfyUI's address, and validation `nodeErrors` reach
 * the caller without Python `traceback` entries, which carry server paths.
 * Over the WebSocket the header is read from the upgrade request, so a client
 * sends it once, on connect.
 *
 * Alongside `/rpc`, the host serves two read-only HTTP routes behind the same
 * token (either `authorization: Bearer <token>` or an `HttpOnly` cookie named
 * by `cookieName`, default `comfy_host_token`, so browser `<img>` tags can
 * load outputs without putting tokens in URLs):
 *
 * - `GET /images/:filename?subfolder=&type=&channel=` proxies ComfyUI's
 *   `/view` (`channel`: `rgb` or `a`, the alpha channel alone).
 * - `GET /previews/:promptId` serves the latest live preview image seen for a
 *   prompt running through this host.
 *
 * Pass `healthEndpoints: true` to also mount unauthenticated `GET /healthz`
 * and `GET /readyz` operational probes emitting only opaque aggregate counts.
 *
 * A `Run` or `RunTemplate` whose caller's socket closes, or that the host
 * stops as it shuts down, is treated as one whose ComfyUI stopped answering:
 * its prompt is left on ComfyUI when the caller can find it again (it gave a
 * `promptId`, or got `Queued`), for a `Run` with that id to follow to its
 * end, and cancelled otherwise. A call the client interrupts (the stream
 * taken from, or interrupted) cancels its prompt, as in process.
 *
 * ```ts
 * const Host = ComfyHost.layer({ token }).pipe(
 *   Layer.provide(ComfyConnection.layer({ baseUrl })),
 *   HttpRouter.serve,
 *   Layer.provide(NodeHttpServer.layer(createServer, { port: 8189, host: "127.0.0.1" }))
 * )
 * ```
 *
 * @since 0.0.0
 */
import { Effect, Layer, Option, type Redacted, Result, Stream } from "effect"
import { Digest } from "effect/crypto"
import { HttpRouter } from "effect/http"
import type { RpcSerialization } from "effect/rpc"
import * as ComfyConnection from "./ComfyConnection.ts"
import * as ComfyHandlers from "./ComfyHandlers.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import * as Files from "./internal/files.ts"
import * as HostCommon from "./internal/host.ts"
import * as ComfyHttp from "./internal/http.ts"
import * as Previews from "./internal/previews.ts"
import * as RpcGuards from "./RpcGuards.ts"

/**
 * `ComfyRpcs` as the host serves it: behind optional `RpcGuards.RateLimit`,
 * `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`. Remote clients use
 * this group so they can decode `Unauthorized` and `RateLimited`.
 *
 * Middleware wraps from innermost to outermost, so runtime execution order is:
 * `HideDefects` → `BearerToken` → `RateLimit` → handler. Unauthenticated
 * callers fail with `Unauthorized` before consuming rate-limit tokens.
 *
 * @since 0.0.0
 * @category groups
 */
export class HostRpcs extends ComfyRpcs.middleware(RpcGuards.RateLimit)
  .middleware(RpcGuards.BearerToken)
  .middleware(RpcGuards.HideDefects) {}

/**
 * Default cookie name accepted on the host's `/images` and `/previews` routes.
 *
 * @since 0.0.3
 * @category constants
 */
export const defaultCookieName: string = HostCommon.defaultCookieName

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  /**
   * The token every caller must send as `authorization: Bearer <token>`. The
   * layer dies when it is empty, has leading or trailing whitespace, or
   * contains an ASCII control character.
   */
  readonly token: Redacted.Redacted
  /** Where the WebSocket is served. Defaults to `/rpc`. */
  readonly path?: HttpRouter.PathInput | undefined
  /**
   * Prefix for proxied ComfyUI output files (`GET <imagesPath>/:filename`).
   * Defaults to `/images`.
   *
   * @since 0.0.3
   */
  readonly imagesPath?: HttpRouter.PathInput | undefined
  /**
   * Prefix for live preview images (`GET <previewsPath>/:promptId`).
   * Defaults to `/previews`.
   *
   * @since 0.0.3
   */
  readonly previewsPath?: HttpRouter.PathInput | undefined
  /**
   * Cookie name accepted alongside `authorization: Bearer <token>` on the
   * read-only `/images` and `/previews` routes (and `/rpc` unless
   * `cookieAuth: false`) for browser clients. Defaults to `comfy_host_token`.
   *
   * @since 0.0.3
   */
  readonly cookieName?: string | undefined
  /**
   * Whether `/rpc` accepts the `HttpOnly` cookie named by `cookieName`
   * alongside `authorization: Bearer <token>` so browser WebSocket and HTTP
   * clients can authenticate without exposing the token to JS. Browser
   * requests carrying an `Origin` header are checked against `Host`
   * (same-origin) and `allowedOrigins` before WebSocket upgrade to prevent
   * cross-site WebSocket hijacking. Defaults to `true`.
   *
   * @since 0.0.3
   */
  readonly cookieAuth?: boolean | undefined
  /**
   * Additional browser `Origin`s (e.g. `https://console.example.com`) allowed
   * to connect to `/rpc` (and `sessionPath`, when mounted). Same-origin
   * requests matching the `Host` header are always allowed; any other browser
   * `Origin` is rejected with `403 Forbidden` before upgrade.
   *
   * @since 0.0.3
   */
  readonly allowedOrigins?: ReadonlyArray<string> | undefined
  /**
   * Transport protocol for `/rpc`: `"websocket"` (`GET`, default) or `"http"`
   * (`POST`, streaming with NDJSON by default for proxies and browser `fetch`).
   *
   * @since 0.0.3
   */
  readonly protocol?: "websocket" | "http" | undefined
  /**
   * Optional route path for browser cookie session login/logout (`POST` sets
   * an `HttpOnly; SameSite=Strict` cookie from `Authorization: Bearer` or
   * `{ token }`; `DELETE` clears it). Omitted by default.
   *
   * @since 0.0.3
   */
  readonly sessionPath?: HttpRouter.PathInput | undefined
  /**
   * RPC serialization layer for `/rpc`. Defaults to `RpcSerialization.layerJson`
   * for `"websocket"` and `RpcSerialization.layerNdjson` for `"http"`; pass
   * `RpcSerialization.layerSchemaBinary()` to transfer images and previews
   * without base64 encoding.
   *
   * @since 0.0.3
   */
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
  /**
   * Mounts unauthenticated `GET /healthz` and `GET /readyz` operational
   * endpoints emitting only opaque aggregate counts (never opening the
   * WebSocket or leaking ComfyUI's URL). Defaults to `false`.
   *
   * @since 0.0.3
   */
  readonly healthEndpoints?: boolean | undefined
}

/**
 * Adds the RPC route (WebSocket or HTTP), the auth-gated `/images` and
 * `/previews` HTTP routes, and optional `/healthz` + `/readyz` and session
 * routes to the `HttpRouter`.
 *
 * Reads optional `RpcGuards.RateLimit` from context via `Effect.serviceOption`
 * (defaulting to no rate limiting when omitted).
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = (
  options: Options
): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyConnection.ComfyConnection> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const setup = yield* HostCommon.prepareHostSetup(options)
      const connection = yield* ComfyConnection.ComfyConnection
      const files = yield* Files.Files
      const previews = yield* Previews.PreviewStore

      const rpc = HostCommon.rpcRoute({
        group: HostRpcs,
        path: options.path ?? "/rpc",
        protocol: setup.protocol,
        allowedOrigins: setup.allowedOrigins
      }).pipe(
        Layer.provide([
          ComfyHandlers.layer.pipe(Layer.provide(HostCommon.handlerSafetyLayers)),
          setup.rateLimit,
          RpcGuards.layerHideDefects,
          setup.bearerToken,
          setup.serialization
        ])
      )

      const images = HttpRouter.add(
        "GET",
        HostCommon.routePrefix(options.imagesPath ?? "/images", ":filename"),
        setup.withAuth(
          Effect.fnUntraced(function* (request) {
            const parsed = yield* Effect.option(HttpRouter.schemaPathParams(HostCommon.ImagePathParams))
            if (Option.isNone(parsed)) {
              return HostCommon.textError("Missing filename", "BadRequest")
            }
            const ref = HostCommon.parseImageRef(request, parsed.value.filename)
            if (Result.isFailure(ref)) {
              return ref.failure
            }
            return yield* HostCommon.respondImage(files.image(ref.success), ref.success.filename)
          })
        )
      )

      const livePreviews = HostCommon.previewsRoute(options.previewsPath, setup.withAuth, (promptId) =>
        previews.get(promptId)
      )

      const health =
        options.healthEndpoints === true
          ? HostCommon.layerHealthEndpoints(
              Effect.map(Stream.runHead(connection.state), (state) => ({
                ready: Option.exists(state, (current) => ComfyConnection.ConnectionState.guards.GaveUp(current))
                  ? 0
                  : 1,
                total: 1
              }))
            )
          : Layer.empty

      return Layer.mergeAll(rpc, images, livePreviews, health, setup.sessionLayer())
    })
  ).pipe(Layer.provide([Previews.layer, Files.layer.pipe(Layer.provide(ComfyHttp.layer)), Digest.layerWebCrypto]))
