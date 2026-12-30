/**
 * Serves `ComfyRpcs` over a WebSocket (or HTTP) and exposes auth-gated image
 * and live preview routes so other processes (a frontend, a remote CLI,
 * `ComfyClient.layerRemote`) can call ComfyUI through this one.
 *
 * Every RPC call needs `authorization: Bearer <token>` and is counted by the
 * host's `rateLimit`, if it has one, and a defect
 * reaches the caller as "Internal error" (see `RpcGuards`) and fails only the
 * call it happened in. An `ErrorStatus` reaches the caller without ComfyUI's
 * `body`, which can name ComfyUI's address, and validation `nodeErrors` reach
 * the caller without Python `traceback` entries, which carry server paths.
 * A call for a named backend (`PoolRouting.withBackend`) fails with a 404: it is
 * for one of several ComfyUIs, and this host has one.
 * Over the WebSocket the header is read from the upgrade request, so a client
 * sends it once, on connect, and an upgrade without it is answered with 401
 * and never opened: a token sent only in a call's own headers does not open
 * one. Over HTTP it is read before the request body, which is capped
 * (`maxBodySize`).
 *
 * Alongside `/rpc`, the host serves two read-only HTTP routes behind the same
 * token (either `authorization: Bearer <token>` or the `HttpOnly` session
 * cookie named by `cookieName`, so browser `<img>` tags can load outputs
 * without putting tokens in URLs):
 *
 * - `GET /images/:filename?subfolder=&type=&channel=` proxies ComfyUI's
 *   `/view` (`channel`: `rgb` or `a`, the alpha channel alone). ComfyUI gives
 *   the names of old files to new ones, so a browser asks each time it shows
 *   one, and gets 304 when it has the file already.
 * - `GET /previews/:promptId` serves the latest live preview image seen for a
 *   prompt running through this host.
 *
 * Browsers. A page cannot set a header on a WebSocket or an `<img>`, so a
 * browser logs in with `POST sessionPath`, which sets the session cookie, and
 * the host must be built with `cookieAuth: true` for that cookie to open
 * `/rpc`. The cookie is `SameSite=Strict`, so a browser sends it only from a
 * page on the host's own site, and the host answers no CORS preflight. What
 * works, then: a page on the host's own origin (`layerRequireLogin` puts it
 * behind the same login), over the WebSocket or HTTP;
 * a page on another origin of the same site (another port or subdomain) that
 * `allowedOrigins` lists, over the WebSocket only, with `/images` and
 * `/previews`. A page on another site cannot call the host from the browser;
 * serve it and the host under one site behind a reverse proxy.
 *
 * ```ts
 * // The host (`comfy serve --session-path /session --cookie-auth` does the same).
 * const Host = ComfyHost.layer({ token, sessionPath: "/session", cookieAuth: true })
 *
 * // The page, on the host's origin, posts the token the user typed once;
 * // then the browser sends the cookie with the WebSocket's handshake.
 * await fetch("/session", { method: "POST", body: JSON.stringify({ token: typed }) })
 * const Comfy = ComfyClient.layerRemote({ url: `wss://${location.host}/rpc` }).pipe(
 *   Layer.provide(Socket.layerWebSocketConstructorGlobal)
 * )
 * ```
 *
 * Pass `healthEndpoints: true` to also mount unauthenticated `GET /healthz`
 * and `GET /readyz` operational probes emitting only opaque aggregate counts.
 *
 * A `Run` or `RunTemplate` whose caller's socket closes, or that the host
 * stops as it shuts down, is treated as one whose ComfyUI stopped answering:
 * its prompt is left on ComfyUI when the caller can find it again (it gave a
 * `promptId`, or got `Queued`), for a `Run` with that id to follow to its
 * end, and cancelled otherwise. Over the WebSocket, a call the client
 * interrupts (the stream taken from, or interrupted) cancels its prompt, as
 * in process. Over HTTP the host cannot tell a client's own stop from a
 * dropped connection or a proxy's timeout, so a call the client interrupts
 * leaves its prompt by the same rule; stop such a prompt with `Interrupt` or
 * `CancelQueued`.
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
import { type ByteSize, Effect, Layer, Option, type Redacted, String } from "effect"
import { Headers, HttpRouter, HttpServerResponse } from "effect/http"
import { RpcMiddleware, type RpcSerialization } from "effect/rpc"
import * as ComfyConnection from "./ComfyConnection.ts"
import { ComfyRequestError } from "./ComfyError.ts"
import * as ComfyHandlers from "./ComfyHandlers.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import * as CallHeaders from "./internal/callHeaders.ts"
import * as Files from "./internal/files.ts"
import * as HostCommon from "./internal/host.ts"
import * as ComfyHttp from "./internal/http.ts"
import { errorStatus } from "./internal/http.ts"
import * as IfRunning from "./internal/ifRunning.ts"
import * as Previews from "./internal/previews.ts"
import * as RpcGuards from "./RpcGuards.ts"

// A call for a named backend, or for one with some tags (`comfy --backend`,
// `comfy --tags`), is for one of several ComfyUIs, and must not reach the only
// one here instead: it may empty a queue.
class OneComfyUI extends RpcMiddleware.Service<OneComfyUI>()("effect-comfy/ComfyHost/OneComfyUI", {
  error: ComfyRequestError
}) {}

const layerOneComfyUI = Layer.succeed(OneComfyUI, (call, { headers }) => {
  const named = Option.map(Headers.get(headers, CallHeaders.backend), (id) => `Unknown ComfyUI backend "${id}"`)
  const tagged = Headers.get(headers, CallHeaders.tags).pipe(
    Option.filter((tags) => String.trim(tags) !== ""),
    Option.map((tags) => `No ComfyUI backend has the tags "${tags}"`)
  )
  return Option.match(
    Option.orElse(named, () => tagged),
    {
      onNone: () => call,
      onSome: (what) =>
        Effect.fail(errorStatus(404, `${what}: this host serves a single ComfyUI, without a name or tags`))
    }
  )
})

/**
 * `ComfyRpcs` as the host serves it: behind optional `RpcGuards.RateLimit`,
 * `RpcGuards.BearerToken`, and `RpcGuards.HideDefects`, whose `Unauthorized`
 * and `RateLimited` a remote client reads by this group.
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

// `HostRpcs` as the layer answers it: past the same guards, by what a call's
// headers ask for, which its clients have no part in.
const ServedRpcs = ComfyRpcs.middleware(OneComfyUI)
  .middleware(IfRunning.HonorIfRunning)
  .middleware(RpcGuards.RateLimit)
  .middleware(RpcGuards.BearerToken)
  .middleware(RpcGuards.HideDefects)

/**
 * Default name of the session cookie (`cookieName`).
 *
 * @since 0.0.2
 * @category constants
 */
export const defaultCookieName = HostCommon.defaultCookieName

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
  /**
   * A second token, accepted wherever `token` is, that alone makes the calls
   * that are the admin's (`RpcGuards.Access`). Here that is `SubscribeLogs`:
   * ComfyUI's log holds every prompt's text and the server's paths. Without it,
   * `token` makes every call. The layer dies on one that `token` could not be
   * either.
   *
   * @since 0.0.12
   */
  readonly adminToken?: Redacted.Redacted | undefined
  /**
   * How many of the RPC calls that `ComfyClient` makes the host lets through, of
   * whom and in what time. Left out, there is no limit. Pictures, previews and
   * a `MultiHost`'s cluster calls are not counted.
   *
   * It counts in memory, or in the `RateLimiterStore` (`effect/persistence`)
   * provided around the host, which several hosts can share.
   *
   * The layer dies with `InvalidOption` when this is left out and a
   * `RpcGuards.RateLimit` is provided around the host: that one limits only
   * procedures of your own.
   *
   * @since 0.0.13
   */
  readonly rateLimit?: RpcGuards.RateLimitOptions | undefined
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
   * Name of the `HttpOnly` session cookie that `POST sessionPath` sets and
   * that `/images` and `/previews` (and `/rpc`, with `cookieAuth: true`)
   * accept in place of `authorization: Bearer <token>`. The cookie holds a
   * value derived from the token (HMAC-SHA256 keyed by it), never the token.
   * `/images` and `/previews` still accept a cookie that holds the token
   * itself, as they did in 0.0.2.
   * Defaults to `comfy_host_token`. The layer dies with `InvalidOption` on a
   * name that is not a cookie name. A `__Host-` name works only over https,
   * where the host marks the cookie `Secure`.
   *
   * @since 0.0.3
   */
  readonly cookieName?: string | undefined
  /**
   * Whether `/rpc` accepts the session cookie in place of
   * `authorization: Bearer <token>`, for a browser page calling it over the
   * WebSocket, where it cannot set a header (the module docs say which pages
   * can). Defaults to `false`: the cookie then opens only `/images` and
   * `/previews`.
   *
   * @since 0.0.3
   */
  readonly cookieAuth?: boolean | undefined
  /**
   * Browser `Origin`s besides the host's own (e.g. `https://console.example.com`)
   * that may call `/rpc` and `sessionPath`. A browser request with any other
   * `Origin` is refused with `403 Forbidden` before the WebSocket upgrade or
   * the HTTP call; a request without `Origin` (not from a browser) is not
   * checked. Only origins on the host's own site gain anything, and only over
   * the WebSocket: the session cookie is `SameSite=Strict`, and the host
   * answers no CORS preflight. The layer dies with `InvalidOption` on an
   * entry that is not an http(s) origin.
   *
   * @since 0.0.3
   */
  readonly allowedOrigins?: ReadonlyArray<string> | undefined
  /**
   * Transport protocol for `/rpc`: `"websocket"` (`GET`, default) or `"http"`
   * (`POST`, streaming with NDJSON by default for proxies and browser `fetch`).
   * Over HTTP a `Run` the client interrupts leaves its prompt, as one whose
   * connection dropped does (see the module docs).
   *
   * @since 0.0.3
   */
  readonly protocol?: "websocket" | "http" | undefined
  /**
   * Optional route path for browser cookie session login/logout (`POST` sets
   * an `HttpOnly; SameSite=Strict; Path=/` cookie, `Secure` over https, from
   * `Authorization: Bearer` or `{ token }`; `DELETE` clears it). Omitted by
   * default.
   *
   * @since 0.0.3
   */
  readonly sessionPath?: HttpRouter.PathInput | undefined
  /**
   * The largest HTTP RPC request body (`protocol: "http"`) the host reads
   * from a caller whose headers authenticate it; a larger one is answered
   * with 413. Defaults to 100 MiB, what a WebSocket message gets from Node's
   * `ws` by default. From any other caller the host reads 64 KiB at most (or
   * `maxBodySize`, when smaller), enough for a call that carries the token in
   * its own headers, for one to be refused with `Unauthorized`, or for a
   * `POST sessionPath` login, and answers 401 past that. The layer dies with
   * `InvalidOption` on a size of zero. The WebSocket's own limit is the
   * server's (`maxPayload` on `NodeHttpServer`).
   *
   * @since 0.0.3
   */
  readonly maxBodySize?: ByteSize.Input | undefined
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
   * endpoints emitting only opaque aggregate counts (never leaking ComfyUI's
   * URL). `/healthz` answers while the host runs. `/readyz` answers 200 when
   * ComfyUI answered `GET /api/system_stats` within 2 seconds and the
   * connection's WebSocket has not given up, and 503 otherwise; one check
   * stands for 5 seconds. A WebSocket that gave up is opened again once
   * ComfyUI answers. Defaults to `false`.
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
 * Dies with `ComfyConnection.InvalidOption` when `rateLimit`,
 * `allowedOrigins`, `cookieName` or `maxBodySize` is invalid, and with
 * `IllegalArgumentError` when `token` or `adminToken` is.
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

      const rpc = setup
        .rpc(ServedRpcs, options.path ?? "/rpc")
        .pipe(
          Layer.provide([
            ComfyHandlers.layer.pipe(Layer.provide(setup.handlerSafety)),
            layerOneComfyUI,
            IfRunning.layer,
            yield* HostCommon.rateLimitLayer(options.rateLimit),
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
            return yield* setup.respondImage(request, parsed.value.filename, (ref) => files.image(ref))
          })
        )
      )

      const livePreviews = HostCommon.previewsRoute(options.previewsPath, setup.withAuth, (promptId) =>
        previews.get(promptId)
      )

      const health = options.healthEndpoints === true ? HostCommon.layerConnectionHealth(connection) : Layer.empty

      return Layer.mergeAll(rpc, images, livePreviews, health, setup.sessionLayer)
    })
  ).pipe(
    Layer.provide([
      // Fresh, so that a second host in the program does not serve the files and previews of the first one's ComfyUI.
      Layer.fresh(Layer.merge(Previews.layer, Files.layer.pipe(Layer.provide(ComfyHttp.layer)))),
      HostCommon.layerCrypto
    ])
  )

/**
 * Puts an app's own HTTP routes behind the host's login, such as the pages that
 * call it. Provide it to the layer that adds the routes, with the options the
 * host is built with.
 *
 * It is the check `/images` makes: the token as `authorization: Bearer <token>`,
 * or the session cookie, which `cookieAuth` does not change. A route runs only
 * for a caller that passes; any other gets `refused`, which defaults to a plain
 * 401 and can be a page that logs in with `POST sessionPath`. A host's
 * `adminToken` opens it as well. An answer without a `cache-control` of its own
 * gets `no-store`, so that no cache on the way hands one caller's page to the
 * next.
 *
 * ```ts
 * const options = { token, sessionPath: "/session", cookieAuth: true } as const
 * const Pages = HttpRouter.add("GET", "/", page).pipe(Layer.provide(ComfyHost.layerRequireLogin(options)))
 * const Host = Layer.merge(ComfyHost.layer(options), Pages)
 * ```
 *
 * @since 0.0.6
 * @category layers
 */
export const layerRequireLogin = (
  options: Pick<Options, "token" | "adminToken" | "cookieName">,
  refused?: HttpServerResponse.HttpServerResponse
): Layer.Layer<never> =>
  HttpRouter.middleware(
    Effect.map(
      HostCommon.prepareHostSetup(options),
      (setup) => (route) =>
        Effect.map(
          setup.withAuth(() => route, refused),
          (response) =>
            Headers.has(response.headers, "cache-control")
              ? response
              : HttpServerResponse.setHeader(response, "cache-control", "no-store")
        )
    )
  ).layer.pipe(Layer.provide(HostCommon.layerCrypto))
