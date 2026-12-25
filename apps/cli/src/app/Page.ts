/**
 * What the page of `comfy app` loads beside its calls: its own files, and the
 * results and previews of the runs. A node can write a file of any type, so
 * only pictures, videos and sounds are shown. The rest is downloaded, or a page
 * among them would run as this one.
 */
import {
  Array,
  Effect,
  type FileSystem,
  type Layer,
  Option,
  Path,
  pipe,
  type PlatformError,
  Schema,
  String
} from "effect"
import {
  Headers,
  type HttpPlatform,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  HttpStaticServer,
  HttpStatus
} from "effect/http"
import { ImageInfo } from "effect-comfy"
import { RunRecord } from "effect-comfy/records"
import { pagePaths } from "./Access.ts"
import { AppRuns } from "./AppRuns.ts"

const policyOf = (rules: ReadonlyArray<string>): string => Array.join(rules, "; ")

// Effect UI sets the styles of single elements.
const pagePolicy = policyOf([
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'"
])

// For a file in a tab of its own, which the browser puts in a page it makes.
const filePolicy = policyOf([
  "default-src 'none'",
  "img-src 'self'",
  "media-src 'self'",
  "style-src 'unsafe-inline'",
  "frame-ancestors 'none'"
])

const defaults = Headers.fromInput({
  "content-security-policy": pagePolicy,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store"
})

/** `response` with the headers that every answer has, unless it has its own. */
export const withHeaders = (response: HttpServerResponse.HttpServerResponse): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.setHeaders(response, Headers.merge(defaults, response.headers))

// SVG is not among them: it can hold scripts.
const canBeShown = /^(?:image\/(?:png|jpeg|gif|webp|avif)|video\/(?:mp4|webm)|audio\/[\w.+-]+)$/

// `encodeURIComponent` keeps four characters that the header may not hold.
const quoted = (name: string): string =>
  pipe(
    encodeURIComponent(String.toWellFormed(name)),
    String.replaceAll("'", "%27"),
    String.replaceAll("(", "%28"),
    String.replaceAll(")", "%29"),
    String.replaceAll("*", "%2A")
  )

const fileHeaders = (file: { readonly type: string; readonly inline: boolean; readonly name: string }) => {
  const isShown = file.inline && canBeShown.test(file.type)
  return {
    "content-type": isShown ? file.type : "application/octet-stream",
    "content-disposition": `${isShown ? "inline" : "attachment"}; filename*=UTF-8''${quoted(file.name)}`,
    "content-security-policy": filePolicy,
    // A kept file never changes. `private` keeps it out of shared caches.
    "cache-control": "private, max-age=31536000, immutable"
  }
}

const notFound = HttpServerResponse.text("There is no such file.", { status: HttpStatus.fromLiteral("NotFound") })

const KeptFile = Schema.Struct({
  run: RunRecord.RunId,
  index: Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
})
const Preview = Schema.Struct({ run: RunRecord.RunId })

const imageType = (bytes: Uint8Array): Effect.Effect<string> =>
  Effect.match(ImageInfo.fromBytes(bytes), {
    onFailure: () => "application/octet-stream",
    onSuccess: ({ format }) => `image/${format}`
  })

/** The routes, with the page's own files from the folder `web`. */
export const layer = (
  web: string
): Layer.Layer<
  never,
  PlatformError.PlatformError,
  HttpRouter.HttpRouter | AppRuns | FileSystem.FileSystem | Path.Path | HttpPlatform.HttpPlatform
> =>
  HttpRouter.use(
    Effect.fnUntraced(function* (router: HttpRouter.HttpRouter) {
      const runs = yield* AppRuns
      const path = yield* Path.Path
      const context = yield* Effect.context<FileSystem.FileSystem | Path.Path | HttpPlatform.HttpPlatform>()

      // It answers requests for a part of a file, which a video needs to be wound.
      const page = yield* HttpStaticServer.make({ root: web, cacheControl: "no-cache" })
      const servePage = Effect.catchTag(page, "HttpServerError", (error) => HttpServerRespondable.toResponse(error))
      yield* Effect.forEach(pagePaths, (at) => router.add("GET", at, servePage), { discard: true })

      const readFile = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
        const { index, run } = yield* HttpRouter.schemaPathParams(KeptFile)
        const file = yield* runs.file(run, index)
        const folder = yield* HttpStaticServer.make({ root: path.dirname(file.path) })
        const response = yield* Effect.provideService(
          folder,
          HttpServerRequest.HttpServerRequest,
          request.modify({ url: `/${encodeURIComponent(path.basename(file.path))}` })
        )
        return HttpServerResponse.setHeaders(response, fileHeaders(file))
      })
      yield* router.add("GET", "/runs/:run/files/:index", (request) =>
        readFile(request).pipe(
          Effect.catchTags({
            NoSuchRun: () => Effect.succeed(notFound),
            SchemaError: () => Effect.succeed(notFound),
            HttpServerError: (error) => HttpServerRespondable.toResponse(error)
          }),
          Effect.orDie,
          Effect.provideContext(context)
        )
      )

      const servePreview = Effect.gen(function* () {
        const { run } = yield* HttpRouter.schemaPathParams(Preview)
        const preview = yield* runs.preview(run)
        return Option.isNone(preview)
          ? notFound
          : HttpServerResponse.uint8Array(preview.value, { contentType: yield* imageType(preview.value) })
      })
      yield* router.add(
        "GET",
        "/runs/:run/preview/:count",
        Effect.catchTag(servePreview, "SchemaError", () => Effect.succeed(notFound))
      )
    })
  )
