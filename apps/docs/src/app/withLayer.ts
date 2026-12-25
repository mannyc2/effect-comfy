import { Effect, Layer } from "effect"

/** Has a layer for this effect alone, which is over when the effect is. */
export const withLayer = <A, E, R, Out, LayerError, In>(
  self: Effect.Effect<A, E, R>,
  layer: Layer.Layer<Out, LayerError, In>
) => Effect.scoped(Effect.flatMap(Layer.build(layer), (context) => Effect.provideContext(self, context)))
