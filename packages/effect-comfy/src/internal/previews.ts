/**
 * Bounded in-memory cache of the latest live preview image per prompt,
 * populated passively as streams observe `ServerEvent.Preview` and read by
 * `ComfyHost`'s `/previews/:promptId` route.
 */
import { Cache, Context, Effect, Layer, type Option } from "effect"
import type { PromptId } from "../ComfySchema.ts"

/** One cached live preview frame. */
export interface CachedPreview {
  readonly format: "jpeg" | "png"
  readonly image: Uint8Array
}

/** Optional preview cache provided by `ComfyHost`. */
export class PreviewStore extends Context.Service<
  PreviewStore,
  {
    readonly record: (promptId: PromptId, preview: CachedPreview) => Effect.Effect<void>
    readonly get: (promptId: PromptId) => Effect.Effect<Option.Option<CachedPreview>>
  }
>()("effect-comfy/internal/PreviewStore") {}

const MAX_PREVIEWS = 32

/** Builds a bounded LRU `PreviewStore` keeping up to `maxEntries` prompts' latest preview. */
export const make = (maxEntries: number = MAX_PREVIEWS): Effect.Effect<PreviewStore["Service"]> =>
  Effect.map(
    Cache.make<PromptId, CachedPreview>({
      capacity: maxEntries,
      timeToLive: "15 minutes",
      lookup: () => Effect.die("PreviewStore is populated via record")
    }),
    (cache) =>
      PreviewStore.of({
        // Invalidate first so `MutableHashMap` refreshes insertion order (true LRU).
        record: (promptId, preview) =>
          Effect.andThen(Cache.invalidate(cache, promptId), Cache.set(cache, promptId, preview)),
        get: (promptId) => Cache.getOption(cache, promptId)
      })
  )

/** Layer providing a fresh bounded `PreviewStore`. */
export const layer: Layer.Layer<PreviewStore> = Layer.effect(PreviewStore, make())
