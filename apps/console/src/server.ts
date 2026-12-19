/**
 * Server composition proving that Effect UI SSR (`HtmlServerHttp.layerHttp`)
 * and `ComfyHost.layer` (`/rpc`, `/images`, `/previews`) mount cleanly onto
 * one `HttpRouter` sharing one `ComfyConnection` and one `Reactivity` service.
 *
 * @since 0.0.0
 */
import { Layer } from "effect"
import type { HttpRouter } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { ComfyClient, type ComfyConnection, ComfyHost } from "effect-comfy"
import { App } from "./App.ts"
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

const rawPages: Layer.Layer<
  never,
  never,
  HttpRouter.HttpRouter | ComfyConnection.ComfyConnection | Reactivity.Reactivity
> = layerHttp(App, {
  routes: ConsoleRoute,
  budget: "1 second",
  document: (page) => renderDocument(page)
}).pipe(Layer.provide(ComfyClient.layerFromConnection))

/**
 * Registers the server-rendered console pages (`GET /`, `GET /system`, `GET *`)
 * on an `HttpRouter`, reading ComfyUI directly over `ComfyConnection`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerPages: Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyConnection.ComfyConnection> =
  rawPages.pipe(Layer.provide(Reactivity.layer))

/**
 * Mounts both the auth-gated `ComfyHost` routes (`/rpc`, `/images/:filename`,
 * `/previews/:promptId`) and the SSR console pages onto one `HttpRouter`,
 * sharing a single `ComfyConnection` and `Reactivity` instance so `/rpc`
 * mutations invalidate shared queries.
 *
 * The browser half (`layerHydrate`) reaches `/rpc` with the session cookie, so
 * pass `cookieAuth: true` and a `sessionPath` (e.g. `"/session"`) in
 * `options`, and have the page log in with `POST <sessionPath>` first.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerServer = (
  options: ComfyHost.Options
): Layer.Layer<never, never, HttpRouter.HttpRouter | ComfyConnection.ComfyConnection> =>
  Layer.mergeAll(ComfyHost.layer(options), rawPages).pipe(Layer.provide(Reactivity.layer))
