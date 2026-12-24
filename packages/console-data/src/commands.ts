/**
 * Host-agnostic `effect/ui` mutation commands over `ComfyClient`, plus a
 * combined `ComfyDataLayer` wiring every query and command to `ComfyClient`.
 *
 * @since 0.0.0
 */
import { Effect, Layer, Schema } from "effect"
import { Command } from "effect/ui"
import { ComfyClient, ComfyError, ComfyRpcs, ComfySchema, QueueState } from "effect-comfy"
import { LiveQueue, PromptProgress, QueueTag, SystemStats } from "./queries.ts"

/**
 * Interrupts the prompt `target` names, or whatever runs with `{ any: true }`,
 * invalidating `QueueTag` when the run exits.
 *
 * @since 0.0.0
 * @category commands
 */
export class InterruptPrompt extends Command.Service<InterruptPrompt>()("comfy/InterruptPrompt", {
  args: { target: ComfyRpcs.Interrupt.payloadSchema },
  success: Schema.Void,
  error: ComfyError.ComfyRequestError,
  mode: "switch",
  invalidates: () => [QueueTag]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      return ({ target }) => comfy("Interrupt", target)
    })
  )
}

/**
 * Cancels one or more pending prompts, applying an optimistic patch to
 * `LiveQueue` while the request is in flight.
 *
 * @since 0.0.0
 * @category commands
 */
export class CancelQueued extends Command.Service<CancelQueued>()("comfy/CancelQueued", {
  args: { promptIds: Schema.Array(ComfySchema.PromptId) },
  success: Schema.Void,
  error: ComfyError.ComfyRequestError,
  mode: "concurrent",
  optimistic: ({ promptIds }) => [LiveQueue.patch({}, (state) => QueueState.withoutQueued(state, promptIds))]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      return ({ promptIds }) => comfy("CancelQueued", { promptIds })
    })
  )
}

/**
 * Clears all pending prompts, applying an optimistic patch to `LiveQueue`.
 *
 * @since 0.0.0
 * @category commands
 */
export class ClearQueue extends Command.Service<ClearQueue>()("comfy/ClearQueue", {
  success: Schema.Void,
  error: ComfyError.ComfyRequestError,
  mode: "switch",
  optimistic: () => [LiveQueue.patch({}, (state) => QueueState.clearPending(state))]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      return () => comfy("ClearQueue", undefined)
    })
  )
}

/**
 * All shared `console-data` query and command services.
 *
 * @since 0.0.0
 * @category models
 */
export type ComfyDataServices = SystemStats | LiveQueue | PromptProgress | InterruptPrompt | CancelQueued | ClearQueue

/**
 * Wires every shared query and command to the provided `ComfyClient`.
 *
 * @since 0.0.0
 * @category layers
 */
export const ComfyDataLayer: Layer.Layer<ComfyDataServices, never, ComfyClient.ComfyClient> = Layer.mergeAll(
  SystemStats.layer,
  LiveQueue.layer,
  PromptProgress.layer,
  InterruptPrompt.layer,
  CancelQueued.layer,
  ClearQueue.layer
)
