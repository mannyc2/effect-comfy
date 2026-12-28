/** Builds what a connection has once for that connection, whatever is over it. */
import { Context, Effect, Layer } from "effect"
import { ComfyConnection } from "../ComfyConnection.ts"

/**
 * Shares `self` among the clients, hosts and pools over one connection, until
 * the last of them closes.
 *
 * Each of those is built anew (`Layer.fresh`). Effect shares a layer by which
 * layer it is and not by what is under it, so with two ComfyUIs in one program
 * the second client would call the first one's, and a host would answer with a
 * client's handlers, which keep nothing from its callers. What ComfyUI has once
 * for a client id, and what keeps a prompt from being queued twice, is still one.
 */
export const oncePerConnection = <A, E, R>(self: Layer.Layer<A, E, R>): Layer.Layer<A, E, ComfyConnection | R> =>
  Layer.fromBuild((memoMap, scope) =>
    Effect.gen(function* () {
      const shared = (yield* ComfyConnection)["~effect-comfy/ComfyConnection"] ?? (yield* Layer.makeMemoMap)
      const built = yield* Layer.buildWithMemoMap(self, shared, scope)
      // It names the connection's map as the one to build in. What is over it goes on in the program's own.
      return Context.add(built, Layer.CurrentMemoMap, memoMap)
    })
  )
