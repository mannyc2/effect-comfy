/**
 * The page and what it needs, next to the host that lets it call ComfyUI.
 *
 * @since 0.0.0
 */
import { Effect, type FileSystem, Layer, type Path, type PlatformError, Redacted } from "effect"
import { type HttpPlatform, HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http"
import { RpcSerialization } from "effect/rpc"
import { type ComfyConnection, ComfyHost } from "effect-comfy"
import { Setup } from "../Recipe.ts"
import type { PageBroken } from "./bundle.ts"

/**
 * Where the page logs in to the host.
 *
 * @since 0.0.0
 * @category constants
 */
export const sessionPath = "/session"

/**
 * What the server hands out: the page's script and styles, the folder its fonts
 * and sample photos are in, and how to fill in the workflow.
 *
 * @since 0.0.0
 * @category models
 */
export interface Options {
  readonly script: Effect.Effect<string, PageBroken>
  /** The script of the page's worker, which does the work on pixels. */
  readonly worker: Effect.Effect<string, PageBroken>
  readonly styles: Effect.Effect<string, PlatformError.PlatformError>
  /** The folder with the page's fonts and the photos to try it on. */
  readonly files: string
  readonly token: Redacted.Redacted
  readonly setup: Setup
}

const document = (token: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="session" content="${token}" />
    <title>Retouch</title>
    <link rel="stylesheet" href="/style.css" />
    <link rel="icon" href="data:," />
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/client.js"></script>
  </body>
</html>`

// A page of another site cannot read this one, but a name it owns could be pointed at this machine.
// Then its pages would be this server's own to the browser, so only this machine's names are answered.
const isHere = (request: HttpServerRequest.HttpServerRequest) =>
  /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/u.test(request.headers["host"] ?? "")

// A page that does not build says so where it would have been, and in the terminal.
const text = <E extends { readonly message: string }>(content: Effect.Effect<string, E>, contentType: string) =>
  Effect.match(content, {
    onFailure: ({ message }) => HttpServerResponse.text(message, { status: 500 }),
    onSuccess: (it) => HttpServerResponse.text(it, { contentType, headers: { "cache-control": "no-store" } })
  })

const NOT_HERE = HttpServerResponse.text("This page is only for the machine it runs on.", { status: 403 })

const answers = (options: Options) => {
  const page = Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
    isHere(request)
      ? HttpServerResponse.text(document(Redacted.value(options.token)), {
          contentType: "text/html; charset=utf-8",
          headers: { "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" }
        })
      : NOT_HERE
  )
  const setup = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    isHere(request) ? Effect.orDie(HttpServerResponse.schemaJson(Setup)(options.setup)) : Effect.succeed(NOT_HERE)
  )
  return Layer.mergeAll(
    HttpRouter.add("GET", "/", page),
    HttpRouter.add("GET", "/client.js", text(options.script, "text/javascript")),
    HttpRouter.add("GET", "/worker.js", text(options.worker, "text/javascript")),
    HttpRouter.add("GET", "/style.css", text(options.styles, "text/css")),
    HttpRouter.add("GET", "/setup", setup)
  )
}

/**
 * Serves the page, its script, its styles and `/setup`, and the host it calls ComfyUI
 * through: `/rpc`, for who has the session that the page logs in with.
 *
 * @since 0.0.0
 * @category layers
 */
export const layer = (
  options: Options
): Layer.Layer<
  never,
  PlatformError.PlatformError,
  | ComfyConnection.ComfyConnection
  | FileSystem.FileSystem
  | HttpPlatform.HttpPlatform
  | HttpRouter.HttpRouter
  | Path.Path
> =>
  Layer.mergeAll(
    answers(options),
    HttpStaticServer.layer({ root: options.files, prefix: "/files", cacheControl: "max-age=3600" }),
    ComfyHost.layer({
      token: options.token,
      cookieAuth: true,
      sessionPath,
      serialization: RpcSerialization.layerSchemaBinary()
    })
  )
