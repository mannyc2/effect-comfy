/**
 * Shared RPC and HTTP media helpers used by both single-server `ComfyHost` and
 * multi-backend `effect-comfy/host` (`MultiHost`).
 */
import { Array, Cause, Effect, Layer, Match, Option, Result, Schema, String } from "effect"
import { type Headers, HttpRouter, HttpServerRequest, HttpServerResponse, HttpStatus, UrlParams } from "effect/http"
import { RpcSchema } from "effect/rpc"
import { ComfyRequestError } from "../ComfyError.ts"
import { FolderType, type ImageRef, PromptId } from "../ComfySchema.ts"
import * as ComfyHttp from "./http.ts"
import { mimeTypeOf } from "./media.ts"
import type { CachedPreview } from "./previews.ts"
import * as RpcGuards from "../RpcGuards.ts"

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

/** Reads the first value of query parameter `name` from `request`. */
export const queryParam = (request: HttpServerRequest.HttpServerRequest, name: string): Option.Option<string> =>
  Option.flatMap(HttpServerRequest.toURL(request), (url) =>
    UrlParams.getFirst(UrlParams.fromInput(url.searchParams), name)
  )

/** Plain-text HTTP error response from a named `HttpStatus.Literal`. */
export const textError = (body: string, status: HttpStatus.Literal): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text(body, { status: HttpStatus.fromLiteral(status) })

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

/** Parses query parameters (`subfolder`, `type`) and `filename` into an `ImageRef`. */
export const parseImageRef = (
  request: HttpServerRequest.HttpServerRequest,
  filename: string
): Result.Result<ImageRef, HttpServerResponse.HttpServerResponse> => {
  const subfolder = Option.getOrElse(queryParam(request, "subfolder"), () => "")
  const folderType = decodeFolderType(Option.getOrElse(queryParam(request, "type"), () => "output"))
  if (Option.isNone(folderType)) {
    return Result.fail(textError("Invalid folder type", "BadRequest"))
  }
  return Result.succeed({ filename, subfolder, type: folderType.value })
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
