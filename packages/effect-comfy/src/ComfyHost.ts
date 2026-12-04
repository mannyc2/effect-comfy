/**
 * Serves `ComfyRpcs` over a WebSocket and exposes auth-gated image and live
 * preview routes so other processes (a frontend, a remote CLI,
 * `ComfyClient.layerRemote`) can call ComfyUI through this one.
 *
 * Every RPC call needs `authorization: Bearer <token>`, and a defect reaches
 * the caller as "Internal error" (see `RpcGuards`) and fails only the call it
 * happened in. An `ErrorStatus` reaches the caller without ComfyUI's `body`,
 * which can name ComfyUI's address, and validation `nodeErrors` reach the
 * caller without Python `traceback` entries, which carry server paths. Over
 * the WebSocket the header is read from the upgrade request, so a client
 * sends it once, on connect.
 *
 * Alongside `/rpc`, the host serves two read-only HTTP routes behind the same
 * token (either `authorization: Bearer <token>` or an `HttpOnly` cookie named
 * by `cookieName`, default `comfy_host_token`, so browser `<img>` tags can
 * load outputs without putting tokens in URLs):
 *
 * - `GET /images/:filename?subfolder=&type=` proxies ComfyUI's `/view`.
 * - `GET /previews/:promptId` serves the latest live preview image seen for a
 *   prompt running through this host.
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
import { Array, Cause, Effect, Layer, Match, Option, type Redacted, Schema, String } from "effect"
import { Digest } from "effect/crypto"
import { HttpRouter, HttpServerRequest, HttpServerResponse, HttpStatus, UrlParams } from "effect/http"
import { RpcSchema, RpcSerialization, RpcServer } from "effect/rpc"
import type { ComfyConnection } from "./ComfyConnection.ts"
import * as ComfyHandlers from "./ComfyHandlers.ts"
import { ComfyRpcs } from "./ComfyRpcs.ts"
import { FolderType, PromptId } from "./ComfySchema.ts"
import * as Files from "./internal/files.ts"
import * as ComfyHttp from "./internal/http.ts"
import { mimeTypeOf } from "./internal/media.ts"
import * as Previews from "./internal/previews.ts"
import * as Prompts from "./internal/prompts.ts"
import { makeVerifier } from "./internal/tokenAuth.ts"
import * as RpcGuards from "./RpcGuards.ts"

/**
 * `ComfyRpcs` as the host serves it: behind the bearer token check and with
 * defect messages hidden. Remote clients use this group, so they can decode
 * `Unauthorized`.
 *
 * @since 0.0.0
 * @category groups
 */
export class HostRpcs extends ComfyRpcs.middleware(RpcGuards.BearerToken).middleware(RpcGuards.HideDefects) {}

/**
 * Default cookie name accepted on the host's `/images` and `/previews` routes.
 *
 * @since 0.0.3
 * @category constants
 */
export const defaultCookieName = "comfy_host_token"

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
   * read-only `/images` and `/previews` routes for browser `<img>` tags.
   * Defaults to `comfy_host_token`.
   *
   * @since 0.0.3
   */
  readonly cookieName?: string | undefined
  /**
   * RPC serialization layer for `/rpc`. Defaults to `RpcSerialization.layerJson`;
   * pass `RpcSerialization.layerSchemaBinary()` to transfer images and previews
   * without base64 encoding.
   *
   * @since 0.0.3
   */
  readonly serialization?: Layer.Layer<RpcSerialization.RpcSerialization> | undefined
}

// A call stopped without its client asking: the client's socket closed, or
// the host is shutting down. The server marks an interrupt the client sends
// with `ClientAbort`.
const callerGone = (cause: Cause.Cause<unknown>): boolean =>
  Cause.hasInterruptsOnly(cause) &&
  !Array.some(
    cause.reasons,
    (reason) => Cause.isInterruptReason(reason) && reason.annotations.has(RpcSchema.ClientAbort.key)
  )

const routePrefix = (prefix: HttpRouter.PathInput, segment: string): HttpRouter.PathInput => {
  const clean = String.replace(prefix, /^\/+|\/+$/g, "")
  return clean === "" ? `/${segment}` : `/${clean}/${segment}`
}

const ImagePathParams = Schema.Struct({ filename: Schema.NonEmptyString })
const PreviewPathParams = Schema.Struct({ promptId: PromptId.check(Schema.isNonEmpty()) })
const decodeFolderType = Schema.decodeUnknownOption(FolderType)

const queryParam = (request: HttpServerRequest.HttpServerRequest, name: string): Option.Option<string> =>
  Option.flatMap(HttpServerRequest.toURL(request), (url) =>
    UrlParams.getFirst(UrlParams.fromInput(url.searchParams), name)
  )

const textError = (body: string, status: HttpStatus.Literal) =>
  HttpServerResponse.text(body, { status: HttpStatus.fromLiteral(status) })

/**
 * Adds the RPC WebSocket route and the auth-gated `/images` and `/previews`
 * HTTP routes to the `HttpRouter`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyConnection> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { checkBearer, checkBearerOrCookie } = yield* makeVerifier(options.token)
      const files = yield* Files.Files
      const previews = yield* Previews.PreviewStore
      const cookieName = options.cookieName ?? defaultCookieName

      const withAuth = <R>(
        handler: (
          request: HttpServerRequest.HttpServerRequest
        ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>
      ) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          if (!(yield* checkBearerOrCookie(request.headers, cookieName))) {
            return textError("Unauthorized", "Unauthorized")
          }
          return yield* handler(request)
        })

      const bearerToken = Layer.succeed(
        RpcGuards.BearerToken,
        RpcGuards.BearerToken.of((effect, { headers }) =>
          Effect.flatMap(checkBearer(headers), (ok) =>
            ok ? effect : Effect.fail(new RpcGuards.Unauthorized({ message: "missing or wrong bearer token" }))
          )
        )
      )

      const rpc = RpcServer.layerHttp({
        group: HostRpcs,
        path: options.path ?? "/rpc",
        protocol: "websocket",
        // Otherwise a defect in one call is sent to the whole socket, and the
        // client fails every other call on it, the streams it follows included.
        disableFatalDefects: true
      }).pipe(
        Layer.provide([
          ComfyHandlers.layer.pipe(
            Layer.provide([
              Layer.succeed(ComfyHttp.KeepErrorBodies, false),
              Layer.succeed(Prompts.KeepTracebacks, false),
              Layer.succeed(Prompts.CallerGone, (cause) => callerGone(cause))
            ])
          ),
          RpcGuards.layerHideDefects,
          bearerToken,
          options.serialization ?? RpcSerialization.layerJson
        ])
      )

      const images = HttpRouter.add(
        "GET",
        routePrefix(options.imagesPath ?? "/images", ":filename"),
        withAuth(
          Effect.fnUntraced(function* (request) {
            const parsed = yield* Effect.option(HttpRouter.schemaPathParams(ImagePathParams))
            if (Option.isNone(parsed)) {
              return textError("Missing filename", "BadRequest")
            }
            const { filename } = parsed.value
            const subfolder = Option.getOrElse(queryParam(request, "subfolder"), () => "")
            const folderType = decodeFolderType(Option.getOrElse(queryParam(request, "type"), () => "output"))
            if (Option.isNone(folderType)) {
              return textError("Invalid folder type", "BadRequest")
            }
            return yield* files.image({ filename, subfolder, type: folderType.value }).pipe(
              Effect.map((bytes) =>
                HttpServerResponse.uint8Array(bytes, {
                  contentType: mimeTypeOf(bytes, filename),
                  headers: {
                    "cache-control": "private, max-age=31536000, immutable",
                    "x-content-type-options": "nosniff"
                  }
                })
              ),
              Effect.catchTag("ComfyRequestError", (error) =>
                Effect.succeed(
                  Match.valueTags(error.reason, {
                    ComfyUnreachable: () => textError("ComfyUI unreachable", "BadGateway"),
                    InvalidAnswer: () => textError("Bad gateway", "BadGateway"),
                    ErrorStatus: ({ status }) =>
                      status === HttpStatus.fromLiteral("NotFound")
                        ? textError("Not found", "NotFound")
                        : status === HttpStatus.fromLiteral("BadRequest") ||
                            status === HttpStatus.fromLiteral("Forbidden")
                          ? HttpServerResponse.text("Invalid image request", { status })
                          : textError("Bad gateway", "BadGateway")
                  })
                )
              )
            )
          })
        )
      )

      const livePreviews = HttpRouter.add(
        "GET",
        routePrefix(options.previewsPath ?? "/previews", ":promptId"),
        withAuth(() =>
          Effect.gen(function* () {
            const parsed = yield* Effect.option(HttpRouter.schemaPathParams(PreviewPathParams))
            if (Option.isNone(parsed)) {
              return textError("Not found", "NotFound")
            }
            const found = yield* previews.get(parsed.value.promptId)
            return Option.match(found, {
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
          })
        )
      )

      return Layer.mergeAll(rpc, images, livePreviews)
    })
  ).pipe(
    Layer.provide([
      Previews.layer,
      Files.layer.pipe(Layer.provide(ComfyHttp.layer), Layer.provide(Layer.succeed(ComfyHttp.KeepErrorBodies, false))),
      Digest.layerWebCrypto
    ])
  )
