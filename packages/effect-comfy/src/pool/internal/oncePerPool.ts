/** Builds what watches a pool once for that pool, whatever is over it. */
import { Context, Effect, Layer } from "effect"
import { ComfyBackends } from "../ComfyBackends.ts"
import { internalsOf } from "./backendInternals.ts"

/**
 * Shares `self` among all that is over one pool, until the last of them closes.
 *
 * Effect shares a layer within one build, by which layer it is and not by what
 * is under it: over a second pool in that build it would do nothing. And each
 * `HttpRouter.serve` is a build of its own, so two servers over one pool would
 * have it twice.
 */
export const oncePerPool = <E, R>(self: Layer.Layer<never, E, R>): Layer.Layer<never, E, ComfyBackends | R> =>
  Layer.fromBuild((_, scope) =>
    Effect.flatMap(ComfyBackends, (backends) =>
      // Its context names this map as the one to build in. Over the pool, the program's own stays that.
      Effect.as(Layer.buildWithMemoMap(self, internalsOf(backends).observers, scope), Context.empty())
    )
  )
