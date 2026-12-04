/**
 * Host-agnostic `effect/ui` queries over `ComfyClient`.
 *
 * Each query delegates to `ComfyClient`, so the provided layer selects the
 * transport: in-process `ComfyClient.layerFromConnection` during SSR or in a
 * local TUI, `ComfyClient.layerRemote` in a hydrated browser or remote TUI /
 * native app, or a fake `ComfyClient` in tests.
 *
 * @since 0.0.0
 */
import { Effect, Schema } from "effect"
import { Query } from "effect/ui"
import { ComfyClient, ComfyError, ComfyRpcs, ComfySchema, PromptState, QueueState } from "effect-comfy"

/**
 * Invalidation tag covering every queue query.
 *
 * @since 0.0.0
 * @category tags
 */
export const QueueTag: Query.Tag = Query.Tag("comfy/queue")

/**
 * Reads `GET /system_stats` via `ComfyClient`.
 *
 * @since 0.0.0
 * @category queries
 */
export class SystemStats extends Query.Service<SystemStats>()("comfy/SystemStats", {
  success: ComfySchema.SystemStats,
  error: ComfyError.ComfyRequestError,
  staleTime: "5 seconds",
  reactivityKeys: () => [ComfyRpcs.ReactivityKeys.systemStats]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      return () => comfy("GetSystemStats", undefined)
    })
  )
}

/**
 * Streams live `QueueState` snapshots over `ComfyRpcs.QueueStatus`.
 *
 * Every component watching `LiveQueue` shares one open stream. Commands that
 * mutate pending entries apply optimistic patches directly to this stream
 * entry, and `InterruptPrompt` invalidates `QueueTag`.
 *
 * @since 0.0.0
 * @category queries
 */
export class LiveQueue extends Query.StreamService<LiveQueue>()("comfy/LiveQueue", {
  success: QueueState.QueueState,
  error: ComfyError.ComfyRequestError,
  tags: [QueueTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      return () => QueueState.fromStream(comfy("QueueStatus", undefined))
    })
  )
}

const WatchPromptError = Schema.Union([ComfyError.ComfyRequestError, ComfyError.PromptNotFound])

/**
 * Streams live `PromptState` snapshots for one prompt via `ComfyRpcs.WatchPrompt`.
 *
 * @since 0.0.0
 * @category queries
 */
export class PromptProgress extends Query.StreamService<PromptProgress>()("comfy/PromptProgress", {
  args: { promptId: ComfySchema.PromptId },
  success: PromptState.PromptState,
  error: WatchPromptError
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      return ({ promptId }) => PromptState.fold(comfy("WatchPrompt", { promptId }))
    })
  )
}
