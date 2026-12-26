/** Every route of the fake ComfyUI. */
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import * as AssetRoutes from "./assetRoutes.ts"
import { FileRoutes } from "./fileRoutes.ts"
import { JobRoutes } from "./jobRoutes.ts"
import { LogRoutes } from "./log.ts"
import { PromptRoutes } from "./promptRoutes.ts"
import { ServerRoutes, TemplateRoutes } from "./serverRoutes.ts"
import { SocketRoutes } from "./sockets.ts"
import { UserDataRoutes } from "./userData.ts"

// The routes ComfyUI has twice: as they are here, and under `/api`.
const TwiceRoutes = Layer.mergeAll(ServerRoutes, UserDataRoutes, PromptRoutes, FileRoutes)

const UnderApi = Layer.effect(
  HttpRouter.HttpRouter,
  Effect.map(HttpRouter.HttpRouter, (router) => router.prefixed("/api"))
)

/**
 * Every route of ComfyUI. The rest is under one address: `/internal` and the
 * static files of `/templates`, which ComfyUI has once, `/ws`, which it says
 * stays without `/api`, and what it only ever had under `/api`.
 */
export const Routes = Layer.mergeAll(
  AssetRoutes.Routes,
  SocketRoutes,
  LogRoutes,
  TemplateRoutes,
  JobRoutes,
  TwiceRoutes,
  Layer.fresh(TwiceRoutes).pipe(Layer.provide(UnderApi))
)
