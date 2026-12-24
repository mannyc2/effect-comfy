/**
 * A snapshot of ComfyUI's prompt queue, with pure updates for UIs and
 * optimistic mutations.
 *
 * @since 0.0.2
 */
import { Array, Schema, Stream } from "effect"
import { type PromptId, type Queue, QueueEntry } from "./ComfySchema.ts"

/**
 * The queue snapshot a UI displays: running prompts, pending prompts in
 * execution order, and the total remaining count.
 *
 * @since 0.0.2
 * @category models
 */
export const QueueState = Schema.Struct({
  running: Schema.Array(QueueEntry),
  pending: Schema.Array(QueueEntry),
  remaining: Schema.Int
})

/**
 * @since 0.0.2
 * @category models
 */
export type QueueState = typeof QueueState.Type

/**
 * An empty queue snapshot.
 *
 * @since 0.0.2
 * @category constants
 */
export const initial: QueueState = {
  running: [],
  pending: [],
  remaining: 0
}

/**
 * Converts a `Queue` response from `GetQueue` or `QueueStatus` into a
 * `QueueState` snapshot.
 *
 * **Example** (Building a snapshot from a `Queue`)
 *
 * ```ts import.meta.vitest
 * import { ComfySchema, QueueState } from "effect-comfy"
 *
 * const state = QueueState.fromQueue({
 *   running: [{ promptId: ComfySchema.PromptId.make("p1"), queueNumber: 0 }],
 *   pending: [{ promptId: ComfySchema.PromptId.make("p2"), queueNumber: 1 }]
 * })
 *
 * state.remaining // => 2
 * ```
 *
 * @since 0.0.2
 * @category constructors
 */
export const fromQueue = (queue: Queue): QueueState => ({
  running: queue.running,
  pending: queue.pending,
  remaining: queue.running.length + queue.pending.length
})

/**
 * Removes pending prompts by id, keeping running prompts untouched. Useful for
 * optimistic UI updates when issuing `CancelQueued`.
 *
 * **Example** (Optimistically removing a pending prompt)
 *
 * ```ts import.meta.vitest
 * import { ComfySchema, QueueState } from "effect-comfy"
 *
 * const p1 = ComfySchema.PromptId.make("p1")
 * const p2 = ComfySchema.PromptId.make("p2")
 * const before = QueueState.fromQueue({
 *   running: [{ promptId: p1, queueNumber: 0 }],
 *   pending: [{ promptId: p2, queueNumber: 1 }]
 * })
 *
 * const after = QueueState.withoutQueued(before, [p1, p2])
 * after.running.length // => 1
 * after.pending.length // => 0
 * after.remaining // => 1
 * ```
 *
 * @since 0.0.2
 * @category reducers
 */
export const withoutQueued = (state: QueueState, promptIds: ReadonlyArray<PromptId>): QueueState => {
  const pending = Array.filter(state.pending, (entry) => !Array.contains(promptIds, entry.promptId))
  return {
    running: state.running,
    pending,
    remaining: state.running.length + pending.length
  }
}

/**
 * Drops every pending prompt, keeping running prompts untouched. Useful for
 * optimistic UI updates when issuing `ClearQueue`.
 *
 * **Example** (Optimistically clearing pending prompts)
 *
 * ```ts import.meta.vitest
 * import { ComfySchema, QueueState } from "effect-comfy"
 *
 * const before = QueueState.fromQueue({
 *   running: [{ promptId: ComfySchema.PromptId.make("p1"), queueNumber: 0 }],
 *   pending: [{ promptId: ComfySchema.PromptId.make("p2"), queueNumber: 1 }]
 * })
 *
 * const after = QueueState.clearPending(before)
 * after.pending // => []
 * after.remaining // => 1
 * ```
 *
 * @since 0.0.2
 * @category reducers
 */
export const clearPending = (state: QueueState): QueueState => ({
  running: state.running,
  pending: [],
  remaining: state.running.length
})

/**
 * Maps a `QueueStatus` stream of `Queue` values into `QueueState` snapshots.
 *
 * @since 0.0.2
 * @category streams
 */
export const fromStream = <E, R>(queues: Stream.Stream<Queue, E, R>): Stream.Stream<QueueState, E, R> =>
  Stream.map(queues, (queue) => fromQueue(queue))
