/**
 * Shared RPC and HTTP media helpers used by both single-server `ComfyHost` and
 * multi-backend `effect-comfy/host` (`MultiHost`).
 */
import {
  Array,
  ByteSize,
  Cause,
  Clock,
  Duration,
  Effect,
  Formatter,
  Layer,
  Match,
  Option,
  Predicate,
  type Redacted,
  Ref,
  Result,
  Schema,
  type Scope,
  Stream,
  String,
  SynchronizedRef
} from "effect"
import {
  Cookies,
  Headers,
  HttpClient,
  HttpIncomingMessage,
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
  HttpStatus,
  ProblemDetails,
  Url,
  UrlParams
} from "effect/http"
import { Digest } from "effect/crypto"
import { Base64Url } from "effect/encoding"
import { type Rpc, type RpcGroup, RpcSchema, RpcSerialization, RpcServer } from "effect/rpc"
import * as ComfyConnection from "../ComfyConnection.ts"
import { ComfyRequestError } from "../ComfyError.ts"
import { FolderType, ImageChannel, PromptId } from "../ComfySchema.ts"
import type { ImageRequest } from "./files.ts"
import * as ComfyHttp from "./http.ts"
import { ifRunning } from "./ifRunning.ts"
import { mimeTypeOf } from "./media.ts"
import type { CachedPreview } from "./previews.ts"
import * as Prompts from "./prompts.ts"
import { adminTokenRefused, makeSessionVerifier } from "./tokenAuth.ts"
import * as RpcGuards from "../RpcGuards.ts"

export { layerCrypto } from "./tokenAuth.ts"

/**
 * Default cookie name accepted by `ComfyHost` and `MultiHost`. Not a
 * `__Host-` name: browsers keep such a cookie only when it is `Secure`, so it
 * would never be set over the plain-http localhost a host usually serves.
 */
export const defaultCookieName = "comfy_host_token"

/**
 * Default limit on an HTTP RPC request body from an authenticated caller,
 * matching the 100 MiB a WebSocket message gets by default (`ws`'s
 * `maxPayload`).
 */
export const defaultMaxBodySize = ByteSize.mebibytes(100)

/**
 * How much of a body the host reads from a caller its headers do not
 * authenticate: enough for a `POST sessionPath` login, or for an HTTP RPC
 * request to be answered with the typed `Unauthorized`, and no more.
 */
export const unauthenticatedBodyLimit = ByteSize.kibibytes(64)

/**
 * A call stopped without its client asking: the client's socket closed, or
 * the host is shutting down. The RPC server marks an interrupt the client
 * sends with `ClientAbort`.
 */
export const callerGone = (cause: Cause.Cause<unknown>): boolean =>
  Cause.hasInterruptsOnly(cause) &&
  !Array.some(
    cause.reasons,
    (reason) => Cause.isInterruptReason(reason) && reason.annotations.has(RpcSchema.ClientAbort.key)
  )

/**
 * `callerGone` over HTTP, where every stop counts: the RPC server marks the
 * end of a request it serves over HTTP as the client's own interrupt, though
 * it comes as much from a dropped connection or a proxy's timeout as from a
 * client that stopped the call.
 */
export const callerGoneOverHttp = (cause: Cause.Cause<unknown>): boolean => Cause.hasInterruptsOnly(cause)

/** Joins a route prefix and path segment with a single leading slash. */
export const routePrefix = (prefix: HttpRouter.PathInput, segment: string): HttpRouter.PathInput => {
  const clean = String.replace(prefix, /^\/+|\/+$/g, "")
  return clean === "" ? `/${segment}` : `/${clean}/${segment}`
}

/** Path parameters for `/images/:filename`. */
export const ImagePathParams = Schema.Struct({ filename: Schema.NonEmptyString })

/** Path parameters for `/previews/:promptId`. */
export const PreviewPathParams = Schema.Struct({ promptId: PromptId.check(Schema.isNonEmpty()) })

const decodeFolderType = Schema.decodeUnknownOption(FolderType)
const decodeImageChannel = Schema.decodeUnknownOption(ImageChannel)

/** Reads the first value of query parameter `name` from `request`. */
export const queryParam = (request: HttpServerRequest.HttpServerRequest, name: string): Option.Option<string> =>
  Option.flatMap(HttpServerRequest.toURL(request), (url) =>
    UrlParams.getFirst(UrlParams.fromInput(url.searchParams), name)
  )

/** Plain-text HTTP error response from a named `HttpStatus.Literal`. */
export const textError = (body: string, status: HttpStatus.Literal): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text(body, { status: HttpStatus.fromLiteral(status) })

const parseOrigin = (raw: string): Option.Option<{ readonly origin: string; readonly host: string }> => {
  if (raw === "null") {
    return Option.none()
  }
  const parsed = Url.fromString(raw)
  if (Result.isFailure(parsed)) {
    return Option.none()
  }
  const url = parsed.success
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return Option.none()
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    return Option.none()
  }
  const host = String.toLowerCase(url.host)
  return Option.some({ origin: `${url.protocol}//${host}`, host })
}

/**
 * Checks `cookieName` as a cookie name (RFC 6265: letters, digits and
 * ``!#$%&'*+-.^_`|~``). Dies with `ComfyConnection.InvalidOption` on any other
 * name, which would otherwise fail only at the first `POST sessionPath`.
 */
export const validateCookieName = (cookieName: string): Effect.Effect<string> =>
  Result.isSuccess(Cookies.makeCookie(cookieName, ""))
    ? Effect.succeed(cookieName)
    : Effect.die(
        new ComfyConnection.InvalidOption({
          option: "cookieName",
          value: Formatter.format(cookieName),
          expected: 'a cookie name of letters, digits and !#$%&\'*+-.^_`|~ (e.g. "comfy_host_token")'
        })
      )

/**
 * Reads `maxBodySize`, `defaultMaxBodySize` when it is left out. Dies with
 * `ComfyConnection.InvalidOption` on one that is not a size, or is zero.
 */
export const resolveMaxBodySize = (input: ByteSize.Input | undefined): Effect.Effect<ByteSize.ByteSize> =>
  input === undefined
    ? Effect.succeed(defaultMaxBodySize)
    : Option.match(
        Option.filter(ByteSize.fromInput(input), (size) => !ByteSize.isZero(size)),
        {
          onNone: () =>
            Effect.die(
              new ComfyConnection.InvalidOption({
                option: "maxBodySize",
                value: Formatter.format(input),
                expected: 'a byte size larger than zero (e.g. "100 MiB")'
              })
            ),
          onSome: (size) => Effect.succeed(size)
        }
      )

/**
 * Validates and normalizes `allowedOrigins` entries (e.g. `https://app.example.com`).
 * Dies with `ComfyConnection.InvalidOption` on malformed origins so typos fail fast.
 */
export const normalizeAllowedOrigins = (
  origins: ReadonlyArray<string> | undefined
): Effect.Effect<ReadonlyArray<string>> => {
  if (origins === undefined) {
    return Effect.succeed([])
  }
  return Effect.forEach(origins, (entry) =>
    Option.match(parseOrigin(entry), {
      onNone: () =>
        Effect.die(
          new ComfyConnection.InvalidOption({
            option: "allowedOrigins",
            value: Formatter.format(entry),
            expected: 'an http:// or https:// origin with no path, query, or fragment (e.g. "https://app.example.com")'
          })
        ),
      onSome: ({ origin }) => Effect.succeed(origin)
    })
  )
}

/**
 * Checks whether `request.headers`'s `Origin` header is permitted.
 * Requests without an `Origin` header (non-browser clients) are allowed.
 * Browser requests carrying `Origin` must either match the `Host` header
 * (same-origin) or appear in `allowedOrigins`.
 */
export const isAllowedOrigin = (headers: Headers.Headers, allowedOrigins: ReadonlyArray<string>): boolean =>
  Option.match(Headers.get(headers, "origin"), {
    onNone: () => true,
    onSome: (rawOrigin) =>
      Option.exists(parseOrigin(rawOrigin), ({ host, origin }) => {
        if (Option.exists(Headers.get(headers, "host"), (reqHost) => String.toLowerCase(reqHost) === host)) {
          return true
        }
        return Array.contains(allowedOrigins, origin)
      })
  })

/** Wraps an HTTP handler with CSWSH/CSRF `Origin` validation (403 on disallowed browser origins). */
export const guardOrigin =
  (allowedOrigins: ReadonlyArray<string>) =>
  <R>(
    handler: (
      request: HttpServerRequest.HttpServerRequest
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>
  ): Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest.HttpServerRequest | R> =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      if (!isAllowedOrigin(request.headers, allowedOrigins)) {
        return textError("Forbidden origin", "Forbidden")
      }
      return yield* handler(request)
    })

const isBodyTooLarge = (defect: unknown): boolean =>
  HttpServerError.isHttpServerError(defect) &&
  Predicate.isTagged(defect.reason, "RequestParseError") &&
  defect.reason.reason === "BodyTooLarge"

/**
 * Mounts an RPC group on `HttpRouter` over WebSocket (`GET`) or HTTP (`POST`)
 * with `Origin` validation at the HTTP layer before upgrade/dispatch.
 *
 * The route checks the headers with `authenticate` before the RPC server sees
 * anything. Over the WebSocket a caller they do not authenticate is answered
 * 401 and never upgraded, so it cannot send messages the server would parse
 * before its middleware refused them. Over HTTP the body is the RPC request: a
 * caller the headers authenticate may send up to `maxBodySize`, and any other
 * up to `unauthenticatedBodyLimit` (or `maxBodySize`, when smaller), enough for
 * a call with the token in its own headers, or for one the middleware refuses
 * with the typed `Unauthorized`. A larger body is not
 * read past the limit, and answered with 413, or 401 for a caller not
 * authenticated.
 */
export const rpcRoute = <Rpcs extends Rpc.Any>(options: {
  readonly group: RpcGroup.RpcGroup<Rpcs>
  readonly path: HttpRouter.PathInput
  readonly protocol: "websocket" | "http"
  readonly allowedOrigins: ReadonlyArray<string>
  readonly authenticate: (headers: Headers.Headers) => Effect.Effect<boolean>
  readonly maxBodySize: ByteSize.ByteSize
  readonly transformRequest?: (
    request: HttpServerRequest.HttpServerRequest
  ) => Effect.Effect<HttpServerRequest.HttpServerRequest, never, HttpRouter.RouteContext>
}): Layer.Layer<
  never,
  never,
  | RpcSerialization.RpcSerialization
  | HttpRouter.HttpRouter
  | Rpc.ToHandler<Rpcs>
  | Rpc.Middleware<Rpcs>
  | Rpc.ServicesServer<Rpcs>
> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const router = yield* HttpRouter.HttpRouter
      const httpEffect: Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        never,
        Scope.Scope | HttpServerRequest.HttpServerRequest
      > =
        options.protocol === "http"
          ? yield* RpcServer.toHttpEffect(options.group, { disableFatalDefects: true })
          : yield* RpcServer.toHttpEffectWebsocket(options.group, { disableFatalDefects: true })
      const method = options.protocol === "http" ? "POST" : "GET"
      const unauthenticatedCap = ByteSize.min(options.maxBodySize, unauthenticatedBodyLimit)
      // The body is read here, under the cap, and the RPC server runs without
      // it: the server gives its handlers the request's context, and a
      // `MaxBodySize` there would cut every ComfyUI answer they read. The
      // request keeps the body, so the server's own read finds it.
      const serveHttp = (request: HttpServerRequest.HttpServerRequest, authenticated: boolean) =>
        request.arrayBuffer.pipe(
          Effect.provideService(
            HttpIncomingMessage.MaxBodySize,
            authenticated ? options.maxBodySize : unauthenticatedCap
          ),
          Effect.matchEffect({
            onFailure: (error) =>
              isBodyTooLarge(error)
                ? Effect.succeed(
                    authenticated
                      ? textError("Request body too large", "PayloadTooLarge")
                      : textError("Unauthorized", "Unauthorized")
                  )
                : Effect.die(error),
            onSuccess: () => httpEffect
          })
        )
      const serve = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        Effect.flatMap(options.authenticate(request.headers), (authenticated) => {
          if (options.protocol === "http") {
            return serveHttp(request, authenticated)
          }
          return authenticated ? httpEffect : Effect.succeed(textError("Unauthorized", "Unauthorized"))
        })
      )
      yield* router.add(
        method,
        options.path,
        guardOrigin(options.allowedOrigins)(
          Effect.fnUntraced(function* (request) {
            if (options.transformRequest === undefined) {
              return yield* serve
            }
            const modified = yield* options.transformRequest(request)
            return yield* Effect.provideService(serve, HttpServerRequest.HttpServerRequest, modified)
          })
        )
      )
    })
  )

/** Default RPC serialization layer for a given host transport protocol. */
export const defaultSerialization = (protocol: "websocket" | "http"): Layer.Layer<RpcSerialization.RpcSerialization> =>
  protocol === "http" ? RpcSerialization.layerNdjson : RpcSerialization.layerJson

/** One credential browser cookie session login accepts, and the cookie value it sets for it. */
export interface SessionCredential {
  readonly sessionValue: string
  readonly checkBearer: (headers: Headers.Headers) => Effect.Effect<boolean>
  readonly checkRaw: (candidate: string) => Effect.Effect<boolean>
}

const SessionBody = Schema.Struct({ token: Schema.String })

const isSecureRequest = (request: HttpServerRequest.HttpServerRequest): boolean => {
  const forwarded = Option.map(Headers.get(request.headers, "x-forwarded-proto"), (proto) =>
    String.toLowerCase(String.trim(Array.headNonEmpty(String.split(proto, ","))))
  )
  if (Option.isSome(forwarded)) {
    return forwarded.value === "https"
  }
  return Option.exists(HttpServerRequest.toURL(request), (url) => url.protocol === "https:")
}

const noStore = { "cache-control": "no-store" } as const

/**
 * Mounts opt-in browser cookie session routes at `path`:
 * - `POST <path>`: accepts `Authorization: Bearer <token>` or JSON `{ token }`
 *   (a body read up to `unauthenticatedBodyLimit`), verifies in constant time,
 *   and sets an `HttpOnly; SameSite=Strict; Path=/` cookie holding the
 *   credential's `sessionValue`, `Secure` when the request came over https.
 * - `DELETE <path>`: expires the cookie.
 */
export const sessionRoutes = (options: {
  readonly path: HttpRouter.PathInput
  readonly cookieName: string
  readonly allowedOrigins: ReadonlyArray<string>
  readonly credentials: ReadonlyArray<SessionCredential>
}): Layer.Layer<never, never, HttpRouter.HttpRouter> => {
  const login = HttpRouter.add(
    "POST",
    options.path,
    guardOrigin(options.allowedOrigins)(
      Effect.fnUntraced(function* (request) {
        let matched: Option.Option<string> = Option.none()
        for (const cred of options.credentials) {
          if (yield* cred.checkBearer(request.headers)) {
            matched = Option.some(cred.sessionValue)
            break
          }
        }
        if (Option.isNone(matched)) {
          const parsed = yield* Effect.option(
            HttpServerRequest.schemaBodyJson(SessionBody).pipe(
              Effect.provideService(HttpIncomingMessage.MaxBodySize, unauthenticatedBodyLimit)
            )
          )
          if (Option.isSome(parsed)) {
            for (const cred of options.credentials) {
              if (yield* cred.checkRaw(parsed.value.token)) {
                matched = Option.some(cred.sessionValue)
                break
              }
            }
          }
        }
        if (Option.isNone(matched)) {
          return HttpServerResponse.text("Unauthorized", {
            status: HttpStatus.fromLiteral("Unauthorized"),
            headers: noStore
          })
        }
        const secure = isSecureRequest(request)
        return yield* HttpServerResponse.empty({
          status: HttpStatus.fromLiteral("NoContent"),
          headers: noStore
        }).pipe(
          HttpServerResponse.setCookie(options.cookieName, matched.value, {
            httpOnly: true,
            sameSite: "strict",
            path: "/",
            secure
          }),
          Effect.orDie
        )
      })
    )
  )

  const logout = HttpRouter.add(
    "DELETE",
    options.path,
    guardOrigin(options.allowedOrigins)(
      Effect.fnUntraced(function* (request) {
        const secure = isSecureRequest(request)
        return yield* HttpServerResponse.empty({
          status: HttpStatus.fromLiteral("NoContent"),
          headers: noStore
        }).pipe(
          HttpServerResponse.expireCookie(options.cookieName, {
            httpOnly: true,
            sameSite: "strict",
            path: "/",
            secure
          }),
          Effect.orDie
        )
      })
    )
  )

  return Layer.merge(login, logout)
}

/** Wraps an HTTP handler with a check of the request's headers, answering `refused` when it fails. */
export const withAuth =
  (check: (headers: Headers.Headers) => Effect.Effect<boolean>) =>
  <E, R>(
    handler: (
      request: HttpServerRequest.HttpServerRequest
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    refused: HttpServerResponse.HttpServerResponse = textError("Unauthorized", "Unauthorized")
  ): Effect.Effect<HttpServerResponse.HttpServerResponse, E, HttpServerRequest.HttpServerRequest | R> =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      if (!(yield* check(request.headers))) {
        return refused
      }
      return yield* handler(request)
    })

type HeaderCheck = (headers: Headers.Headers) => Effect.Effect<boolean>

/** RPC middleware that runs a call whose headers pass `check`, and refuses any other with `message`. */
export const tokenGuard =
  (check: HeaderCheck, message: string) =>
  <A, E, R>(call: Effect.Effect<A, E, R>, { headers }: { readonly headers: Headers.Headers }) =>
    Effect.flatMap(check(headers), (ok): Effect.Effect<A, E | RpcGuards.Unauthorized, R> =>
      ok ? call : Effect.fail(new RpcGuards.Unauthorized({ message }))
    )

// `SubscribeLogs` is the admin's: ComfyUI's log holds every prompt's text and
// the server's paths. `checkAdmin` is `checkRpc` on a host with one token.
const bearerTokenLayer = (checkRpc: HeaderCheck, checkAdmin: HeaderCheck): Layer.Layer<RpcGuards.BearerToken> => {
  const anyToken = tokenGuard(checkRpc, "missing or wrong bearer token")
  const adminToken = tokenGuard(checkAdmin, adminTokenRefused)
  return Layer.succeed(
    RpcGuards.BearerToken,
    RpcGuards.BearerToken.of((call, request) =>
      Predicate.isTagged(request.rpc, "SubscribeLogs") ? adminToken(call, request) : anyToken(call, request)
    )
  )
}

/** Parses query parameters (`subfolder`, `type`, `channel`) and `filename` into an `ImageRequest`. */
const parseImageRef = (
  request: HttpServerRequest.HttpServerRequest,
  filename: string
): Result.Result<ImageRequest, HttpServerResponse.HttpServerResponse> => {
  const subfolder = Option.getOrElse(queryParam(request, "subfolder"), () => "")
  const folderType = decodeFolderType(Option.getOrElse(queryParam(request, "type"), () => "output"))
  if (Option.isNone(folderType)) {
    return Result.fail(textError("Invalid folder type", "BadRequest"))
  }
  const rawChannel = queryParam(request, "channel")
  let channel: ImageChannel | undefined
  if (Option.isSome(rawChannel)) {
    const parsedChannel = decodeImageChannel(rawChannel.value)
    if (Option.isNone(parsedChannel)) {
      return Result.fail(textError("Invalid channel", "BadRequest"))
    }
    channel = parsedChannel.value
  }
  return Result.succeed({
    filename,
    subfolder,
    type: folderType.value,
    ...(channel === undefined ? {} : { channel })
  })
}

// Whether the browser says it still has the file with this tag (RFC 9110, section 13.1.2).
const holds = (request: HttpServerRequest.HttpServerRequest, etag: string): boolean =>
  Option.exists(Headers.get(request.headers, "if-none-match"), (tags) =>
    Array.some(String.split(tags, ","), (tag) => String.replace(String.trim(tag), /^W\//, "") === etag)
  )

/**
 * An image as its HTTP response. ComfyUI gives a new picture the name of an old
 * one (after its folder is emptied, or an upload with `overwrite`), so a browser
 * asks each time, and gets 304 while the bytes are the ones it has.
 *
 * The file may be an HTML page or an SVG that a user stored: opened by its
 * address, `sandbox` lets it run no script and gives it an origin of its own, so
 * it cannot call the host with the reader's session cookie.
 */
const imageResponse = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  bytes: Uint8Array,
  filename: string
) {
  const { digest } = yield* Digest.Digest
  const etag = `"${Base64Url.encode(yield* digest(Digest.sha256, bytes))}"`
  const caching = { "cache-control": "private, no-cache", etag }
  return holds(request, etag)
    ? HttpServerResponse.empty({ status: HttpStatus.fromLiteral("NotModified"), headers: caching })
    : HttpServerResponse.uint8Array(bytes, {
        contentType: mimeTypeOf(bytes, filename),
        headers: { ...caching, "content-security-policy": "sandbox", "x-content-type-options": "nosniff" }
      })
})

/** Maps a `ComfyRequestError` from `/view` to a wire-safe HTTP error response. */
const imageErrorResponse = (error: ComfyRequestError): HttpServerResponse.HttpServerResponse =>
  Match.valueTags(error.reason, {
    ComfyUnreachable: () => textError("ComfyUI unreachable", "BadGateway"),
    InvalidAnswer: () => textError("Bad gateway", "BadGateway"),
    ErrorStatus: ({ status }) =>
      status === HttpStatus.fromLiteral("NotFound")
        ? textError("Not found", "NotFound")
        : status === HttpStatus.fromLiteral("BadRequest") || status === HttpStatus.fromLiteral("Forbidden")
          ? HttpServerResponse.text("Invalid image request", { status })
          : textError("Bad gateway", "BadGateway")
  })

const isComfyRequestError = Schema.is(ComfyRequestError)

/**
 * Answers a request for the image `filename` with what `fetch` gets, which may
 * also fail with a response of its own.
 */
export type RespondImage = (
  request: HttpServerRequest.HttpServerRequest,
  filename: string,
  fetch: (ref: ImageRequest) => Effect.Effect<Uint8Array, ComfyRequestError | HttpServerResponse.HttpServerResponse>
) => Effect.Effect<HttpServerResponse.HttpServerResponse>

const makeRespondImage = (digest: Digest.Digest["Service"]): RespondImage =>
  Effect.fnUntraced(function* (request, filename, fetch) {
    const ref = parseImageRef(request, filename)
    if (Result.isFailure(ref)) {
      return ref.failure
    }
    return yield* fetch(ref.success).pipe(
      Effect.provideService(ComfyHttp.KeepErrorBodies, false),
      Effect.matchEffect({
        onSuccess: (bytes) => imageResponse(request, bytes, filename),
        onFailure: (error) => Effect.succeed(isComfyRequestError(error) ? imageErrorResponse(error) : error)
      }),
      Effect.provideService(Digest.Digest, digest)
    )
  })

/** Builds a live preview HTTP response (or 404 when absent). */
export const previewResponse = (found: Option.Option<CachedPreview>): HttpServerResponse.HttpServerResponse =>
  Option.match(found, {
    onNone: () => textError("Not found", "NotFound"),
    onSome: ({ format, image }) =>
      HttpServerResponse.uint8Array(image, {
        contentType: format === "png" ? "image/png" : "image/jpeg",
        headers: {
          "cache-control": "no-store",
          "x-content-type-options": "nosniff"
        }
      })
  })

/** Auth-gated `GET <previewsPath>/:promptId` route shared by `ComfyHost` and `MultiHost`. */
export const previewsRoute = (
  previewsPath: HttpRouter.PathInput | undefined,
  auth: ReturnType<typeof withAuth>,
  getPreview: (promptId: PromptId) => Effect.Effect<Option.Option<CachedPreview>>
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  HttpRouter.add(
    "GET",
    routePrefix(previewsPath ?? "/previews", ":promptId"),
    auth(() =>
      Effect.gen(function* () {
        const parsed = yield* Effect.option(HttpRouter.schemaPathParams(PreviewPathParams))
        if (Option.isNone(parsed)) {
          return textError("Not found", "NotFound")
        }
        return previewResponse(yield* getPreview(parsed.value.promptId))
      })
    )
  )

/**
 * Safety context layers applied to RPC handlers served over a host boundary
 * with `protocol`: no ComfyUI error bodies or Python tracebacks, and which
 * stops count as the caller going away (`callerGone`, or
 * `callerGoneOverHttp`).
 */
export const handlerSafetyLayers = (protocol: "websocket" | "http"): Layer.Layer<never> =>
  Layer.mergeAll(
    Layer.succeed(ComfyHttp.KeepErrorBodies, false),
    Layer.succeed(Prompts.KeepTracebacks, false),
    Layer.succeed(
      Prompts.CallerGone,
      protocol === "http" ? (cause) => callerGoneOverHttp(cause) : (cause) => callerGone(cause)
    )
  )

/** Common transport and auth options shared by `ComfyHost` and `MultiHost`. */
export interface HostTransportOptions {
  readonly token: Redacted.Redacted
  readonly adminToken?: Redacted.Redacted | undefined
  /** Where `MultiHost` first took its admin token. */
  readonly cluster?: boolean | { readonly adminToken?: Redacted.Redacted | undefined } | undefined
  readonly path?: HttpRouter.PathInput | undefined
  readonly imagesPath?: HttpRouter.PathInput | undefined
  readonly previewsPath?: HttpRouter.PathInput | undefined
  readonly cookieName?: string | undefined
  readonly cookieAuth?: boolean | undefined
  readonly allowedOrigins?: ReadonlyArray<string> | undefined
  readonly protocol?: "websocket" | "http" | undefined
  readonly sessionPath?: HttpRouter.PathInput | undefined
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
  readonly maxBodySize?: ByteSize.Input | undefined
}

const eitherCheck =
  (first: HeaderCheck, second: HeaderCheck): HeaderCheck =>
  (headers) =>
    Effect.flatMap(first(headers), (ok) => (ok ? Effect.succeed(true) : second(headers)))

/**
 * Resolves the shared verifiers, origin allowlist, cookie/token auth guards,
 * transport protocol, RPC serialization, optional `RpcGuards.RateLimit` layer,
 * and optional browser cookie session routes for `ComfyHost` and `MultiHost`.
 *
 * `adminToken` is a second credential: accepted wherever the user token is, it
 * alone passes `checkAdminRpc`, and `POST sessionPath` logs it in too.
 */
export const prepareHostSetup = Effect.fnUntraced(function* (options: HostTransportOptions) {
  const adminToken =
    options.adminToken ?? (Predicate.isObject(options.cluster) ? options.cluster.adminToken : undefined)
  const user = yield* makeSessionVerifier(options.token)
  const admin = adminToken === undefined ? undefined : yield* makeSessionVerifier(adminToken)
  const allowedOrigins = yield* normalizeAllowedOrigins(options.allowedOrigins)
  const cookieName = yield* validateCookieName(options.cookieName ?? defaultCookieName)
  const maxBodySize = yield* resolveMaxBodySize(options.maxBodySize)
  const existingRateLimit = yield* Effect.serviceOption(RpcGuards.RateLimit)
  const rateLimit: Layer.Layer<RpcGuards.RateLimit> = Option.match(existingRateLimit, {
    onNone: () => RpcGuards.layerRateLimitDisabled,
    onSome: (service) => Layer.succeed(RpcGuards.RateLimit, service)
  })
  const cookieAuth = options.cookieAuth === true
  const protocol = options.protocol ?? "websocket"
  const serialization = options.serialization ?? defaultSerialization(protocol)

  // RPC routes read the session cookie only with `cookieAuth`; the media
  // routes always do, as an `<img>` tag cannot send a header, and take a
  // cookie that holds the token too, as they did in 0.0.2.
  const rpcCheck = (verifier: typeof user): HeaderCheck =>
    cookieAuth ? (headers) => verifier.checkBearerOrSession(headers, cookieName) : verifier.checkBearer
  const checkUserMedia: HeaderCheck = (headers) => user.checkMedia(headers, cookieName)
  const checkUserRpc = rpcCheck(user)
  const checkAdminRpc = admin === undefined ? checkUserRpc : rpcCheck(admin)
  const checkRpc = admin === undefined ? checkUserRpc : eitherCheck(checkUserRpc, checkAdminRpc)
  const checkMedia =
    admin === undefined
      ? checkUserMedia
      : eitherCheck(
          (headers) => checkUserMedia(headers),
          (headers) => admin.checkMedia(headers, cookieName)
        )

  const credentials: ReadonlyArray<SessionCredential> = admin === undefined ? [user] : [user, admin]
  const sessionLayer: Layer.Layer<never, never, HttpRouter.HttpRouter> =
    options.sessionPath === undefined
      ? Layer.empty
      : sessionRoutes({ path: options.sessionPath, cookieName, allowedOrigins, credentials })

  // The RPC route for `group` at `path`, with this host's transport and auth.
  const rpc = <Rpcs extends Rpc.Any>(
    group: RpcGroup.RpcGroup<Rpcs>,
    path: HttpRouter.PathInput,
    transformRequest?: (
      request: HttpServerRequest.HttpServerRequest
    ) => Effect.Effect<HttpServerRequest.HttpServerRequest, never, HttpRouter.RouteContext>
  ) =>
    rpcRoute({
      group,
      path,
      protocol,
      allowedOrigins,
      authenticate: checkRpc,
      maxBodySize,
      ...(transformRequest === undefined ? {} : { transformRequest })
    })

  return {
    allowedOrigins,
    cookieName,
    cookieAuth,
    protocol,
    serialization,
    withAuth: withAuth(checkMedia),
    checkAdminRpc,
    bearerToken: bearerTokenLayer(checkRpc, checkAdminRpc),
    respondImage: makeRespondImage(yield* Digest.Digest),
    handlerSafety: handlerSafetyLayers(protocol),
    rateLimit,
    sessionLayer,
    rpc
  }
})

/** Point-in-time aggregate readiness counts emitted by `/healthz` and `/readyz`. */
export interface ReadinessCounts {
  readonly ready: number
  readonly total: number
}

// How long `layerConnectionHealth` waits for ComfyUI to answer, and how long
// one answer stands for every `/readyz` after it.
const readinessTimeout = Duration.seconds(2)
const readinessTtl = Duration.seconds(5)

// A reading of the monotonic clock, so a change of the wall clock changes no age.
const now = Effect.map(Clock.monotonicTimeNanos, (nanos) => Duration.nanos(nanos))

interface ReadinessCheck {
  readonly at: Duration.Duration
  readonly counts: ReadinessCounts
}

// The last check while it stands, or a new one.
const freshReadiness = Effect.fnUntraced(function* (
  check: Effect.Effect<ReadinessCounts>,
  last: Option.Option<ReadinessCheck>
) {
  const started = yield* now
  if (Option.isSome(last) && Duration.isLessThan(Duration.subtract(started, last.value.at), readinessTtl)) {
    return [last.value.counts, last] as const
  }
  const counts = yield* check
  return [counts, Option.some({ at: yield* now, counts })] as const
})

/**
 * `layerHealthEndpoints` for `ComfyHost`, whose `/readyz` reports the ComfyUI
 * behind `connection` ready when it answered `GET /api/system_stats` with a
 * success within two seconds, and the connection's WebSocket has not given up
 * without connecting since. One check stands for five seconds, and checks run
 * one at a time, so `/readyz` polling does not reach ComfyUI more often. It
 * does not start a ComfyUI that a call would, nor keep it from stopping.
 *
 * A WebSocket that gave up while ComfyUI answers again is opened again, as
 * the next call through the host would: once the host reads as not ready, a
 * load balancer sends it no calls, and nothing else would. The host stays not
 * ready until that socket connects.
 */
export const layerConnectionHealth = (
  connection: ComfyConnection.ComfyConnection["Service"]
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const http = HttpClient.filterStatusOk(connection.http)
      const answers = ifRunning(http.get("/api/system_stats")).pipe(
        Effect.flatMap((response) => response.arrayBuffer),
        Effect.as(true),
        Effect.catchTag("HttpClientError", () =>
          Effect.as(Effect.logDebug("ComfyUI did not answer the readiness check"), false)
        ),
        Effect.timeoutOrElse({ duration: readinessTimeout, orElse: () => Effect.succeed(false) })
      )
      const reopen = ifRunning(Effect.scoped(connection.events)).pipe(
        Effect.catchTag("ComfyRequestError", () =>
          Effect.logDebug("Could not reopen ComfyUI's WebSocket after it gave up")
        )
      )
      // Whether the socket gave up and has not connected since. A socket
      // opened again reads `Connecting`, as a new host's first one does, so
      // only what came before tells the two apart.
      const gaveUpSinceConnected = yield* Ref.make(false)
      const { guards } = ComfyConnection.ConnectionState
      yield* Effect.forkIn(
        Stream.runForEach(connection.state, (state) => {
          if (guards.GaveUp(state)) {
            return Ref.set(gaveUpSinceConnected, true)
          }
          return guards.Connected(state) ? Ref.set(gaveUpSinceConnected, false) : Effect.void
        }),
        scope
      )
      const check = Effect.gen(function* () {
        const reachable = yield* answers
        const gaveUp = Option.exists(yield* Stream.runHead(connection.state), (state) => guards.GaveUp(state))
        if (gaveUp) {
          yield* Ref.set(gaveUpSinceConnected, true)
          if (reachable) {
            yield* Effect.forkIn(reopen, scope)
          }
        }
        const down = yield* Ref.get(gaveUpSinceConnected)
        return { ready: reachable && !down ? 1 : 0, total: 1 }
      })
      const last = yield* SynchronizedRef.make(Option.none<ReadinessCheck>())
      return layerHealthEndpoints(
        SynchronizedRef.modifyEffect(last, (previous) => freshReadiness(check, previous)),
        Effect.succeed(1)
      )
    })
  )

/**
 * Mounts unauthenticated `GET /healthz` (process liveness, with the number of
 * backends from `backends`) and `GET /readyz` (at least one backend ready to
 * accept work, as `readiness` counts it, else 503 RFC 9457
 * `application/problem+json`), emitting only opaque aggregate counts with
 * `Cache-Control: no-store`.
 *
 * `/healthz` does not run `readiness`: a liveness probe that waited on a
 * ComfyUI that hangs would time out and get a healthy host restarted.
 */
export const layerHealthEndpoints = (
  readiness: Effect.Effect<ReadinessCounts>,
  backends: Effect.Effect<number> = Effect.map(readiness, ({ total }) => total)
): Layer.Layer<never, never, HttpRouter.HttpRouter> => {
  const healthz = HttpRouter.add(
    "GET",
    "/healthz",
    Effect.map(backends, (total) =>
      HttpServerResponse.jsonUnsafe(
        { status: "ok", backends: total },
        { status: HttpStatus.fromLiteral("OK"), headers: noStore }
      )
    )
  )

  const readyz = HttpRouter.add(
    "GET",
    "/readyz",
    Effect.map(readiness, ({ ready, total }) => {
      if (ready > 0) {
        return HttpServerResponse.jsonUnsafe(
          { status: "ready", ready, total },
          { status: HttpStatus.fromLiteral("OK"), headers: noStore }
        )
      }
      return HttpServerResponse.setHeader(
        ProblemDetails.toResponse({
          type: ProblemDetails.blankType,
          status: HttpStatus.fromLiteral("ServiceUnavailable"),
          title: "Service Unavailable",
          detail: total === 0 ? "No ComfyUI backends are registered" : "No ComfyUI backend is currently ready",
          ready: 0,
          total
        }),
        "cache-control",
        "no-store"
      )
    })
  )

  return Layer.merge(healthz, readyz)
}
