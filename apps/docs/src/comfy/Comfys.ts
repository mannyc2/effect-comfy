/** The library's client for each ComfyUI that someone connects. Its code loads with the first of them. */
import { Effect, Layer, LayerMap } from "effect"
import { chunk } from "../app/chunk.ts"

export class Comfys extends LayerMap.Service<Comfys>()("docs/comfy/Comfys", {
  lookup: (address: string) =>
    Layer.unwrap(
      Effect.map(
        chunk(() => import("./client.ts")),
        ({ clientOf }) => clientOf(address)
      )
    ),
  // The next run finds the socket open.
  idleTimeToLive: "5 minutes"
}) {}

/** The client of the ComfyUI at an address, which stays for whoever is next. One that didn't load is not kept. */
export const comfyAt = (comfys: Comfys["Service"], address: string) =>
  Effect.tapError(comfys.contextEffect(address), () => comfys.invalidate(address))

export const withComfy = <A, E, R>(self: Effect.Effect<A, E, R>, comfys: Comfys["Service"], address: string) =>
  Effect.scoped(Effect.flatMap(comfyAt(comfys, address), (context) => Effect.provideContext(self, context)))
