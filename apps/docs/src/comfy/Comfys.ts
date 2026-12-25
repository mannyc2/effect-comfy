/** The library's client for each ComfyUI that someone connects. Its code loads with the first of them. */
import { Effect, Layer, LayerMap } from "effect"

export class Comfys extends LayerMap.Service<Comfys>()("docs/comfy/Comfys", {
  lookup: (address: string) =>
    Layer.unwrap(
      Effect.map(
        Effect.promise(() => import("./client.ts")),
        ({ clientOf }) => clientOf(address)
      )
    ),
  // The next run finds the socket open.
  idleTimeToLive: "5 minutes"
}) {}

/** Has the client of the ComfyUI at an address, which stays for whoever is next. */
export const withComfy = <A, E, R>(self: Effect.Effect<A, E, R>, comfys: Comfys["Service"], address: string) =>
  Effect.scoped(Effect.flatMap(comfys.contextEffect(address), (context) => Effect.provideContext(self, context)))
