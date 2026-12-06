/**
 * Shared RPC and HTTP media helpers used by both single-server `ComfyHost` and
 * multi-backend `effect-comfy/host` (`MultiHost`).
 */
import {
  Array,
  Cause,
  Effect,
  Formatter,
  Layer,
  Match,
  Option,
  Redacted,
  Result,
  Schema,
  type Scope,
  String
} from "effect"
import {
  Headers,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
  HttpStatus,
  ProblemDetails,
  Url,
  UrlParams
} from "effect/http"
import { type Rpc, type RpcGroup, RpcSchema, RpcSerialization, RpcServer } from "effect/rpc"
import * as ComfyConnection from "../ComfyConnection.ts"
import { ComfyRequestError } from "../ComfyError.ts"
import { FolderType, ImageChannel, ImageResolution, PromptId } from "../ComfySchema.ts"
import type { ImageRequest } from "./files.ts"
import * as ComfyHttp from "./http.ts"
import { mimeTypeOf } from "./media.ts"
import type { CachedPreview } from "./previews.ts"
import * as Prompts from "./prompts.ts"
import { makeVerifier } from "./tokenAuth.ts"
import * as RpcGuards from "../RpcGuards.ts"

/** Default cookie name accepted by `ComfyHost` and `MultiHost`. */
export const defaultCookieName = "comfy_host_token"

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
const decodeImageResolution = Schema.decodeUnknownOption(Schema.FiniteFromString.pipe(Schema.decodeTo(ImageResolution)))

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

/**
 * Mounts an RPC group on `HttpRouter` over WebSocket (`GET`) or HTTP (`POST`)
 * with `Origin` validation at the HTTP layer before upgrade/dispatch.
 */
export const rpcRoute = <Rpcs extends Rpc.Any>(options: {
  readonly group: RpcGroup.RpcGroup<Rpcs>
  readonly path: HttpRouter.PathInput
  readonly protocol: "websocket" | "http"
  readonly allowedOrigins: ReadonlyArray<string>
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
      yield* router.add(
        method,
        options.path,
        guardOrigin(options.allowedOrigins)(
          Effect.fnUntraced(function* (request) {
            if (options.transformRequest === undefined) {
              return yield* httpEffect
            }
            const modified = yield* options.transformRequest(request)
            return yield* Effect.provideService(httpEffect, HttpServerRequest.HttpServerRequest, modified)
          })
        )
      )
    })
  )

/** Default RPC serialization layer for a given host transport protocol. */
export const defaultSerialization = (protocol: "websocket" | "http"): Layer.Layer<RpcSerialization.RpcSerialization> =>
  protocol === "http" ? RpcSerialization.layerNdjson : RpcSerialization.layerJson

/** One credential verifier accepted by browser cookie session login. */
export interface SessionCredential {
  readonly token: Redacted.Redacted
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
 * - `POST <path>`: accepts `Authorization: Bearer <token>` or JSON `{ token }`,
 *   verifies in constant time, and sets an `HttpOnly; SameSite=Strict; Path=/` cookie.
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
        let matched: Option.Option<Redacted.Redacted> = Option.none()
        for (const cred of options.credentials) {
          if (yield* cred.checkBearer(request.headers)) {
            matched = Option.some(cred.token)
            break
          }
        }
        if (Option.isNone(matched)) {
          const parsed = yield* Effect.option(HttpServerRequest.schemaBodyJson(SessionBody))
          if (Option.isSome(parsed)) {
            for (const cred of options.credentials) {
              if (yield* cred.checkRaw(parsed.value.token)) {
                matched = Option.some(cred.token)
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
          HttpServerResponse.setCookie(options.cookieName, Redacted.value(matched.value), {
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

/** Wraps an HTTP handler with bearer-or-cookie token authentication. */
export const withAuth =
  (checkBearerOrCookie: (headers: Headers.Headers, cookieName: string) => Effect.Effect<boolean>, cookieName: string) =>
  <R>(
    handler: (
      request: HttpServerRequest.HttpServerRequest
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>
  ): Effect.Effect<HttpServerResponse.HttpServerResponse, never, HttpServerRequest.HttpServerRequest | R> =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      if (!(yield* checkBearerOrCookie(request.headers, cookieName))) {
        return textError("Unauthorized", "Unauthorized")
      }
      return yield* handler(request)
    })

/** Builds the `RpcGuards.BearerToken` layer backed by `checkBearer`. */
export const bearerTokenLayer = (
  checkBearer: (headers: Headers.Headers) => Effect.Effect<boolean>
): Layer.Layer<RpcGuards.BearerToken> =>
  Layer.succeed(
    RpcGuards.BearerToken,
    RpcGuards.BearerToken.of((effect, { headers }) =>
      Effect.flatMap(checkBearer(headers), (ok) =>
        ok ? effect : Effect.fail(new RpcGuards.Unauthorized({ message: "missing or wrong bearer token" }))
      )
    )
  )

/** Parses query parameters (`subfolder`, `type`, `res`, `channel`) and `filename` into an `ImageRequest`. */
export const parseImageRef = (
  request: HttpServerRequest.HttpServerRequest,
  filename: string
): Result.Result<ImageRequest, HttpServerResponse.HttpServerResponse> => {
  const subfolder = Option.getOrElse(queryParam(request, "subfolder"), () => "")
  const folderType = decodeFolderType(Option.getOrElse(queryParam(request, "type"), () => "output"))
  if (Option.isNone(folderType)) {
    return Result.fail(textError("Invalid folder type", "BadRequest"))
  }
  const rawRes = queryParam(request, "res")
  let res: ImageResolution | undefined
  if (Option.isSome(rawRes)) {
    const parsedRes = decodeImageResolution(rawRes.value)
    if (Option.isNone(parsedRes)) {
      return Result.fail(textError("Invalid resolution", "BadRequest"))
    }
    res = parsedRes.value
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
    ...(res === undefined ? {} : { res }),
    ...(channel === undefined ? {} : { channel })
  })
}

/** Builds an immutable image HTTP response with MIME sniffing and nosniff headers. */
export const imageSuccessResponse = (bytes: Uint8Array, filename: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.uint8Array(bytes, {
    contentType: mimeTypeOf(bytes, filename),
    headers: {
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff"
    }
  })

/** Maps a `ComfyRequestError` from `/view` to a wire-safe HTTP error response. */
export const imageErrorResponse = (error: ComfyRequestError): HttpServerResponse.HttpServerResponse =>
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
 * Runs an image fetch with `KeepErrorBodies = false` at request time and maps
 * bytes or `ComfyRequestError` into an HTTP response.
 */
export const respondImage: {
  <R>(
    fetchBytes: Effect.Effect<Uint8Array, ComfyRequestError, R>,
    filename: string
  ): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>
  <E, R>(
    fetchBytes: Effect.Effect<Uint8Array, ComfyRequestError | E, R>,
    filename: string,
    onOtherError: (error: E) => HttpServerResponse.HttpServerResponse
  ): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>
} = <E, R>(
  fetchBytes: Effect.Effect<Uint8Array, ComfyRequestError | E, R>,
  filename: string,
  onOtherError?: (error: E) => HttpServerResponse.HttpServerResponse
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  fetchBytes.pipe(
    Effect.provideService(ComfyHttp.KeepErrorBodies, false),
    Effect.match({
      onSuccess: (bytes) => imageSuccessResponse(bytes, filename),
      onFailure: (error) =>
        isComfyRequestError(error)
          ? imageErrorResponse(error)
          : onOtherError !== undefined
            ? onOtherError(error)
            : textError("Bad gateway", "BadGateway")
    })
  )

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

/** Shared safety context layers applied to RPC handlers served over a host boundary. */
export const handlerSafetyLayers = Layer.mergeAll(
  Layer.succeed(ComfyHttp.KeepErrorBodies, false),
  Layer.succeed(Prompts.KeepTracebacks, false),
  Layer.succeed(Prompts.CallerGone, (cause) => callerGone(cause))
)

/** Common transport and auth options shared by `ComfyHost` and `MultiHost`. */
export interface HostTransportOptions {
  readonly token: Redacted.Redacted
  readonly path?: HttpRouter.PathInput | undefined
  readonly imagesPath?: HttpRouter.PathInput | undefined
  readonly previewsPath?: HttpRouter.PathInput | undefined
  readonly cookieName?: string | undefined
  readonly cookieAuth?: boolean | undefined
  readonly allowedOrigins?: ReadonlyArray<string> | undefined
  readonly protocol?: "websocket" | "http" | undefined
  readonly sessionPath?: HttpRouter.PathInput | undefined
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

/**
 * Resolves the shared verifier, origin allowlist, cookie/token auth guards,
 * transport protocol, RPC serialization, optional `RpcGuards.RateLimit` layer,
 * and optional browser cookie session routes for `ComfyHost` and `MultiHost`.
 */
export const prepareHostSetup = Effect.fnUntraced(function* (options: HostTransportOptions) {
  const verifier = yield* makeVerifier(options.token)
  const allowedOrigins = yield* normalizeAllowedOrigins(options.allowedOrigins)
  const existingRateLimit = yield* Effect.serviceOption(RpcGuards.RateLimit)
  const rateLimit: Layer.Layer<RpcGuards.RateLimit> = Option.match(existingRateLimit, {
    onNone: () => RpcGuards.layerRateLimitDisabled,
    onSome: (service) => Layer.succeed(RpcGuards.RateLimit, service)
  })
  const cookieName = options.cookieName ?? defaultCookieName
  const cookieAuth = options.cookieAuth !== false
  const protocol = options.protocol ?? "websocket"
  const serialization = options.serialization ?? defaultSerialization(protocol)
  const auth = withAuth(verifier.checkBearerOrCookie, cookieName)
  const checkUserRpc = cookieAuth
    ? (headers: Headers.Headers) => verifier.checkBearerOrCookie(headers, cookieName)
    : verifier.checkBearer
  const bearerToken = bearerTokenLayer(checkUserRpc)
  const baseCredential: SessionCredential = {
    token: options.token,
    checkBearer: verifier.checkBearer,
    checkRaw: verifier.checkRaw
  }
  const sessionLayer = (
    extraCredentials: ReadonlyArray<SessionCredential> = []
  ): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
    options.sessionPath === undefined
      ? Layer.empty
      : sessionRoutes({
          path: options.sessionPath,
          cookieName,
          allowedOrigins,
          credentials: [baseCredential, ...extraCredentials]
        })

  return {
    verifier,
    allowedOrigins,
    cookieName,
    cookieAuth,
    protocol,
    serialization,
    withAuth: auth,
    checkUserRpc,
    bearerToken,
    rateLimit,
    sessionLayer
  }
})

/** Point-in-time aggregate readiness counts emitted by `/healthz` and `/readyz`. */
export interface ReadinessCounts {
  readonly ready: number
  readonly total: number
}

/**
 * Mounts unauthenticated `GET /healthz` (process liveness) and `GET /readyz`
 * (at least one backend eligible to accept work, else 503 RFC 9457
 * `application/problem+json`), emitting only opaque aggregate counts with
 * `Cache-Control: no-store`.
 */
export const layerHealthEndpoints = (
  readiness: Effect.Effect<ReadinessCounts>
): Layer.Layer<never, never, HttpRouter.HttpRouter> => {
  const healthz = HttpRouter.add(
    "GET",
    "/healthz",
    Effect.map(readiness, ({ total }) =>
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
