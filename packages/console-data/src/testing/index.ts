/**
 * Shared test fixtures and fake data layers for `@effect-comfy/console-data`
 * consumers (Web, OpenTUI, and Native tests).
 *
 * @since 0.0.0
 */
import { Effect, Layer, Stream } from "effect"
import { Reactivity } from "effect/reactivity"
import { ComfySchema, QueueState } from "effect-comfy"
import { CancelQueued, ClearQueue, InterruptPrompt, LiveQueue, SystemStats } from "../index.ts"

/** @since 0.0.0 */
export const p1: ComfySchema.PromptId = ComfySchema.PromptId.make("p1")

/** @since 0.0.0 */
export const p2: ComfySchema.PromptId = ComfySchema.PromptId.make("p2")

/** @since 0.0.0 */
export const sampleStats: ComfySchema.SystemStats = {
  system: {
    os: "posix",
    python_version: "3.12.4",
    comfyui_version: "0.46.4"
  },
  devices: [
    {
      name: "RTX 4090",
      type: "cuda",
      index: 0,
      vram_total: 24 * 1024 ** 3,
      vram_free: 18 * 1024 ** 3
    }
  ]
}

/** @since 0.0.0 */
export const sampleQueue: QueueState.QueueState = QueueState.fromQueue({
  running: [{ promptId: p1, queueNumber: 1 }],
  pending: [{ promptId: p2, queueNumber: 2 }]
})

/**
 * Provides fake `SystemStats`, `LiveQueue`, command handlers, and `Reactivity`
 * for `Scene` / `Play` / SSR tests without starting an HTTP server.
 *
 * @since 0.0.0
 * @category layers
 */
export const fakeDataLayer = (options?: {
  readonly stats?: ComfySchema.SystemStats | undefined
  readonly queue?: QueueState.QueueState | undefined
}) =>
  Layer.mergeAll(
    Reactivity.layer,
    SystemStats.toLayer(() => Effect.succeed(options?.stats ?? sampleStats)),
    LiveQueue.toLayer(() => Stream.concat(Stream.make(options?.queue ?? sampleQueue), Stream.never)),
    InterruptPrompt.toLayer(() => Effect.void),
    CancelQueued.toLayer(() => Effect.void),
    ClearQueue.toLayer(() => Effect.void)
  )
