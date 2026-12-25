/** The worker that draws, as the page sees it. */
import { BrowserWorker } from "@effect/platform-browser"
import { Context, Layer } from "effect"
import { RpcClient, type RpcClientError, type RpcGroup } from "effect/rpc"
import { Drawing } from "./Drawing.ts"

export class Drawer extends Context.Service<
  Drawer,
  RpcClient.RpcClient<RpcGroup.Rpcs<typeof Drawing>, RpcClientError.RpcClientError>
>()("docs/export/Drawer") {}

/** Starts the worker, which loads all that draws. It ends with the last panel that is open. */
export const layer = Layer.effect(Drawer, RpcClient.make(Drawing)).pipe(
  Layer.provide(RpcClient.layerProtocolWorker({ size: 1 })),
  Layer.provide(BrowserWorker.layer(() => new Worker(new URL("./draw.worker.ts", import.meta.url), { type: "module" })))
)
