import { type Context, Effect, Layer } from "effect"
import { KeyValueStore, Persistence } from "effect/persistence"
import { Artifact, Step } from "../../src/eval/index.ts"

// The step cache and the artifacts over one key-value store, which outlives them.
const over = (store: Context.Service.Shape<typeof KeyValueStore.KeyValueStore>) =>
  Layer.mergeAll(Step.layer.pipe(Layer.provide(Persistence.layerKvs)), Artifact.layer).pipe(
    Layer.provide(Layer.succeed(KeyValueStore.KeyValueStore, store))
  )

/** `effect` with a layer of its own, built for it and closed after it. */
export const withLayer = <A, E, R, Services, E2, R2>(
  effect: Effect.Effect<A, E, R>,
  services: Layer.Layer<Services, E2, R2>
) => Effect.scoped(Effect.flatMap(Layer.build(services), (context) => Effect.provide(effect, context)))

/** `effect` as a program run anew: nothing in memory, and the store the test's runs share. */
export const newRun = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(KeyValueStore.KeyValueStore, (store) => withLayer(effect, over(store)))
