/// <reference types="vite/client" />
import { Array, Effect, FileSystem, Layer, Schema, Semaphore, String } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { KeyValueStore } from "effect/persistence"
import { AtomRegistry } from "effect/reactivity"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { NodeServices } from "@effect/platform-node"
import { document } from "virtual:effect/ui/document"
import { App } from "./App.ts"
import * as Machine from "./app/Machine.ts"
import * as Prepare from "./app/Prepare.ts"
import * as Theme from "./app/Theme.ts"
import { statusOf } from "./app/statusOf.ts"
import { Comfys } from "./comfy/Comfys.ts"
import { GetLacking } from "./comfy/Lacking.ts"
import * as Reach from "./comfy/Reach.ts"
import { Collection } from "./data/Collection.ts"
import { PageMissing, Pages, reader } from "./data/Pages.ts"
import { nodeSpecsLayer } from "./data/nodes.ts"
import { engineLayer } from "./engine/Engine.ts"
import { OpenExample } from "./open/examples.ts"
import * as Inbox from "./open/Inbox.ts"
import * as Opener from "./open/Opener.ts"
import { guidePaths } from "./pages/Guides.ts"
import { referencePaths } from "./pages/Reference.ts"
import { toolPaths } from "./pages/Tools.ts"
import { programsLayer } from "./program/Programs.ts"
import { Index } from "./reference/Data.ts"
import { DocsRoute } from "./routes.ts"
import { runnerLayer } from "./run/Runner.ts"
import { NodeIndex } from "./tools/nodes/Data.ts"

const fromJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

const PagesFiles = Layer.effect(
  Pages,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return Pages.of({
      read: (name) =>
        fs.readFileString(`${import.meta.env["PAGES"]}/${name}.json`).pipe(
          Effect.flatMap((text) => fromJson(text)),
          Effect.mapError(() => new PageMissing({ page: name }))
        )
    })
  })
).pipe(Layer.provide(NodeServices.layer))

// The build asks for all pages at once, and all of them together need more memory than Node gives itself.
const AFewAtATime = HttpRouter.middleware(
  Effect.map(Semaphore.make(16), (lock) => (page) => Semaphore.withPermit(lock)(page)),
  { global: true }
)

const PagesHttp = layerHttp(App, {
  routes: DocsRoute,
  document,
  // Those that are written together wait for each other.
  budget: "1 minute",
  status: (route, rendered) => statusOf(route, rendered)
}).pipe(
  Layer.provide([
    Layer.mergeAll(
      engineLayer,
      runnerLayer,
      GetLacking.layer,
      nodeSpecsLayer,
      programsLayer,
      Layer.provideMerge(OpenExample.layer, Inbox.layer),
      Layer.provideMerge(Prepare.layer, Opener.layerNone)
    ).pipe(Layer.provide(Comfys.layer), Layer.provideMerge(PagesFiles), Layer.provide(FetchHttpClient.layer)),
    Layer.mergeAll(Machine.layer, Theme.layer).pipe(
      Layer.provide(Reach.layer),
      Layer.provide(Comfys.layer),
      Layer.provide(FetchHttpClient.layer),
      Layer.provideMerge([AtomRegistry.layer, KeyValueStore.layerMemory])
    )
  ])
)

export default Layer.merge(PagesHttp, AFewAtATime)

const { recipes } = await Effect.runPromise(
  Effect.flatMap(reader(Collection), (read) => read("collection")).pipe(Effect.provide(PagesFiles))
)
const index = await Effect.runPromise(
  Effect.flatMap(reader(Index), (read) => read("reference/index")).pipe(Effect.provide(PagesFiles))
)
const nodes = await Effect.runPromise(
  Effect.flatMap(reader(NodeIndex), (read) => read("nodes/index")).pipe(Effect.provide(PagesFiles))
)

const paths = [
  "/",
  "/workflows",
  "/workflows/yours",
  ...Array.map(recipes, ({ id }) => DocsRoute.Recipe.href({ params: { id } })),
  ...guidePaths,
  ...referencePaths(index),
  DocsRoute.Design.href(),
  DocsRoute.Licences.href(),
  ...toolPaths,
  ...Array.map(nodes.entries, ({ name }) => DocsRoute.ToolNode.href({ params: { name } })),
  "/404"
]

const wanted: ReadonlyArray<string> = String.split(import.meta.env["DOCS_PAGES"], ",")
export const prerender = Array.filter(paths, (path) =>
  Array.some(wanted, (page) => path === page || String.startsWith(path, `${page}/`))
)
