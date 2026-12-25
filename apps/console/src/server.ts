/**
 * Server composition proving that Effect UI SSR (`HtmlServerHttp.layerHttp`)
 * and `ComfyHost.layer` (`/rpc`, `/images`, `/previews`) mount cleanly onto
 * one `HttpRouter` sharing one `ComfyConnection` and one `Reactivity` service.
 *
 * The pages are rendered with what ComfyUI answers, in their HTML and in their
 * hydration state, so they are behind the host's login too. There is no layer
 * with the pages alone: it would show them to anyone.
 *
 * @since 0.0.0
 */
import { Layer } from "effect"
import { type HttpRouter, HttpServerResponse } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { ComfyClient, type ComfyConnection, ComfyHost } from "effect-comfy"
import { App } from "./App.ts"
import { loginDocument, sessionPath } from "./login.ts"
import { ConsoleRoute } from "./routes.ts"

/**
 * Wraps an Effect UI server render in a full HTML5 document with serialized
 * hydration state.
 *
 * @since 0.0.0
 * @category rendering
 */
export const renderDocument = <Model>(page: HtmlServer.Rendered<Model>): string => `<!doctype html>
<html ${page.htmlAttributes}>
  <head>
    <meta charset="utf-8" />
    ${page.head}
  </head>
  <body ${page.bodyAttributes}>
    <div id="app">${page.html}</div>
    <script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>
    <script type="module" src="/client.js"></script>
  </body>
</html>`

const pages: Layer.Layer<
  never,
  never,
  HttpRouter.HttpRouter | ComfyConnection.ComfyConnection | Reactivity.Reactivity
> = layerHttp(App, {
  routes: ConsoleRoute,
  budget: "1 second",
  document: (page) => renderDocument(page)
}).pipe(Layer.provide(ComfyClient.layerFromConnection))

/**
 * What the console's server takes: the host's options, but for the two a
 * browser needs to log in, which `layerServer` sets.
 *
 * @since 0.0.0
 * @category models
 */
export type ServerOptions = Omit<ComfyHost.Options, "cookieAuth" | "sessionPath">

/**
 * Mounts the `ComfyHost` routes (`/rpc`, `/images/:filename`,
 * `/previews/:promptId`) and the SSR console pages (`GET *`) onto one
 * `HttpRouter`, all behind the host's login, sharing a single
 * `ComfyConnection` and `Reactivity` instance so `/rpc` mutations invalidate
 * shared queries.
 *
 * Who isn't logged in gets `loginDocument` with a 401 on every page. It logs in
 * with `POST /session`, whose cookie then opens the pages, and `/rpc` for the
 * browser half (`layerHydrate`).
 *
 * @since 0.0.0
 * @category layers
 */
export const layerServer = (
  options: ServerOptions
): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyConnection.ComfyConnection> => {
  const login = HttpServerResponse.text(loginDocument, { status: 401, contentType: "text/html" })
  return Layer.mergeAll(
    ComfyHost.layer({ ...options, cookieAuth: true, sessionPath }),
    pages.pipe(Layer.provide(ComfyHost.layerRequireLogin(options, login)))
  ).pipe(Layer.provide(Reactivity.layer))
}
