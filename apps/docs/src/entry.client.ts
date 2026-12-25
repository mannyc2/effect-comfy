import { Effect, Layer, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { KeyValueStore } from "effect/persistence"
import { AtomRegistry } from "effect/reactivity"
import { Router } from "effect/ui"
import { BrowserRouter, HtmlHydrate } from "effect/ui/html"
import { App } from "./App.ts"
import * as Machine from "./app/Machine.ts"
import * as Prepare from "./app/Prepare.ts"
import * as Theme from "./app/Theme.ts"
import { Comfys } from "./comfy/Comfys.ts"
import { GetLacking } from "./comfy/Lacking.ts"
import * as Reach from "./comfy/Reach.ts"
import { PagesHttp } from "./data/Pages.ts"
import { nodeSpecsLayer } from "./data/nodes.ts"
import { engineLayer } from "./engine/Engine.ts"
import { OpenExample } from "./open/examples.ts"
import * as Inbox from "./open/Inbox.ts"
import * as Opener from "./open/Opener.ts"
import { programsLayer } from "./program/Programs.ts"
import { DocsRoute } from "./routes.ts"
import { runnerLayer } from "./run/Runner.ts"

const fromJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Any))

/** A browser that blocks cookies throws when a page only looks for its storage. */
const keptLayer = Layer.catchCause(
  KeyValueStore.layerStorage(() => localStorage),
  () => KeyValueStore.layerMemory
)

const Main = Layer.unwrap(
  Effect.gen(function* () {
    const root = yield* Effect.fromNullishOr(document.querySelector<HTMLElement>("#app"))
    const state = yield* Effect.fromNullishOr(document.querySelector("#state")?.textContent)
    return HtmlHydrate.hydrate(App, Router.props(DocsRoute), root, yield* fromJson(state))
  })
).pipe(
  Layer.provide([
    BrowserRouter.layer({ routes: DocsRoute }),
    Layer.mergeAll(
      engineLayer,
      runnerLayer,
      GetLacking.layer,
      nodeSpecsLayer,
      programsLayer,
      Layer.provideMerge(OpenExample.layer, Inbox.layer),
      Layer.provideMerge(Prepare.layer, Opener.layer)
    ).pipe(Layer.provide(Comfys.layer), Layer.provideMerge(PagesHttp), Layer.provide(FetchHttpClient.layer)),
    Layer.mergeAll(Machine.layer, Theme.layer).pipe(
      Layer.provide(Reach.layer),
      Layer.provide(Comfys.layer),
      Layer.provide(FetchHttpClient.layer),
      Layer.provideMerge([AtomRegistry.layer, keptLayer])
    )
  ])
)

Layer.launch(Main).pipe(Effect.runFork)
