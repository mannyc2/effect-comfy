import { Effect, Layer } from "effect"

/** Builds layers as one program does: what they have in common, it builds once. */
export const program = Effect.map(Effect.all([Layer.makeMemoMap, Effect.scope]), ([memoMap, scope]) => ({
  build: <A, E>(built: Layer.Layer<A, E>) => Layer.buildWithMemoMap(built, memoMap, scope)
}))
