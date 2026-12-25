/** The worker of the export panel, for a page that shows a picture before anyone asks for one. It starts with the first thing that is asked of it, since it takes megabytes to load. */
import { BrowserWorker } from "@effect/platform-browser"
import { Layer } from "effect"
import { RpcClient } from "effect/rpc"
import { Drawer } from "../export/Drawer.ts"
import { Drawing } from "../export/Drawing.ts"

export const layer = Layer.effect(Drawer, RpcClient.make(Drawing)).pipe(
  Layer.provide(RpcClient.layerProtocolWorker({ minSize: 0, maxSize: 1, timeToLive: "10 minutes" })),
  Layer.provide(
    BrowserWorker.layer(() => new Worker(new URL("../export/draw.worker.ts", import.meta.url), { type: "module" }))
  )
)
