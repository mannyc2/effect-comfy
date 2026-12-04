/**
 * Browser hydration layer for the Effect UI web console spike.
 *
 * Connects to the host's `ComfyHost` WebSocket via `ComfyClient.layerRemote`
 * and hydrates the server-rendered DOM in place. Launch with
 * `Layer.launch(layerHydrate(...))` from the browser bundle entry.
 *
 * @since 0.0.0
 */
import { Layer } from "effect"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import { type Renderer, Router } from "effect/ui"
import { BrowserRouter, HtmlHydrate } from "effect/ui/html"
import { ComfyClient } from "effect-comfy"
import { App } from "./App.ts"
import { ConsoleRoute } from "./routes.ts"

/**
 * Builds a `Layer` that hydrates `App` over server-rendered HTML in `container`
 * using `state` and connects its `ComfyClient` to `rpcUrl`.
 *
 * @since 0.0.0
 * @category layers
 */
export const layerHydrate = (options: {
  readonly container: globalThis.Element
  readonly state: Renderer.State
  readonly rpcUrl: string
}): Layer.Layer<never> =>
  HtmlHydrate.hydrate(App, Router.props(ConsoleRoute), options.container, options.state).pipe(
    Layer.provide(
      Layer.mergeAll(
        BrowserRouter.layer({ routes: ConsoleRoute }),
        Reactivity.layer,
        ComfyClient.layerRemote({ url: options.rpcUrl }).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal))
      )
    )
  )
