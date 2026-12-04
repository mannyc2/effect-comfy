/**
 * Routed root component for the web console spike.
 *
 * @since 0.0.0
 */
import { ComfyDataLayer, type ComfyDataServices } from "@effect-comfy/console-data"
import { Schema } from "effect"
import { Command, Component, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import type { ComfyClient } from "effect-comfy"
import { ConsoleMonitorNoDeps } from "./ConsoleMonitor.ts"
import { ConsoleRoute } from "./routes.ts"

const ConsoleNavigation = Router.navigable(ConsoleRoute)

/**
 * Root navigation messages.
 *
 * @since 0.0.0
 * @category messages
 */
export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: ConsoleRoute },
  ClickedBackHome: {}
})

/**
 * Routed web console root without data layers provided (for SSR and Play tests
 * providing fake query/command layers).
 *
 * @since 0.0.0
 * @category components
 */
export const AppNoDeps = Html.component({
  name: "ConsoleApp",
  props: Schema.Struct({ route: ConsoleRoute }),
  model: Schema.Struct({ route: ConsoleRoute }),
  message: AppMessage
}).make({
  init: ($) => ({ route: $.props.route }),
  update: ($, message) =>
    AppMessage.match(message, {
      ChangedRoute: ({ route }) => ({ route }),
      ClickedBackHome: () => $.run(ConsoleNavigation.Home.push().pipe(Command.asNoop))
    }),
  subscriptions: ({ model }) => [
    Router.subscription(ConsoleRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [Head.titleTemplate((title) => `${title} · effect-comfy`), HtmlHead.lang("en")],
  view: (h, { route }) =>
    h.div(
      h.header(
        h.h1("effect-comfy console"),
        h.nav(
          h.a.attr("href", ConsoleRoute.Home.href()).children("Queue"),
          " · ",
          h.a.attr("href", ConsoleRoute.System.href()).children("System")
        )
      ),
      h.main(
        ConsoleRoute.match(route, {
          Home: (matched) =>
            ConsoleMonitorNoDeps(h, {
              key: ConsoleRoute.printPath(matched),
              props: { initialTab: "queue" }
            }),
          System: (matched) =>
            ConsoleMonitorNoDeps(h, {
              key: ConsoleRoute.printPath(matched),
              props: { initialTab: "system" }
            }),
          NotFound: () =>
            h.section(
              h.h2("Page not found"),
              h.button.attr("type", "button").on("click", AppMessage.ClickedBackHome()).children("Back to queue")
            )
        })
      )
    )
})

/**
 * Routed web console root with `ComfyDataLayer` provided; requires only
 * `ComfyClient` and `Router.Services`.
 *
 * @since 0.0.0
 * @category components
 */
export const App: Component.Provided<typeof AppNoDeps, ComfyDataServices, ComfyClient.ComfyClient> = Component.provide(
  AppNoDeps,
  ComfyDataLayer
)
