/**
 * A ComfyUI that starts, serves a while and stops, as on a rented GPU or an
 * autoscaled pod: wait until it is ready, warm it up, and drain it before
 * it goes.
 *
 * - `waitUntilReady` checks until ComfyUI answers `GET /api/object_info`, with
 *   the node classes a caller names, and fails with `NotReady` when it has
 *   not within a bound. ComfyUI loads every node, custom nodes included,
 *   before it starts listening, so a ComfyUI that answers has its nodes; a
 *   class it lacks is a custom node that failed to import.
 * - `warmup` runs small workflows to their end, so the first real run does
 *   not pay for loading the models.
 * - `drainWhenIdle` waits until nothing runs and nothing waits in ComfyUI's
 *   queue, and fails with `NotIdle` when that takes longer than a bound.
 * - `layer` does all three for the life of a layer: ready and warm before
 *   the layers built on it start, drained after they stop.
 *
 * They go through `ComfyClient`, so they work in process and through a
 * `ComfyHost` alike. For a backend of a pool, `PoolLifecycle` in
 * `effect-comfy/pool` does the same through the pool's own health probes,
 * and also takes the backend in and out of rotation.
 *
 * @since 0.0.4
 */
import { Duration, Effect, Layer, Option, Record, Ref, Schema, Stream } from "effect"
import { ComfyClient, ifRunning } from "./ComfyClient.ts"
import {
  ComfyRequestError,
  type PromptNotFound,
  type PromptValidationError,
  type RunFailed,
  type RunInterrupted
} from "./ComfyError.ts"
import { Queue } from "./ComfySchema.ts"
import {
  drainTimeout,
  queueSummary,
  readinessMessage,
  readySettings,
  untilEmpty,
  untilReady
} from "./internal/lifecycle.ts"
import type { ApiWorkflow } from "./workflow/ApiWorkflow.ts"

/**
 * How `waitUntilReady` checks.
 *
 * @since 0.0.4
 * @category models
 */
export interface ReadyOptions {
  /**
   * How long to wait in all before failing with `NotReady`. Defaults to 5
   * minutes; it must be a finite duration longer than zero.
   */
  readonly timeout?: Duration.Input | undefined
  /** How long between checks. Defaults to 1 second; it must be a finite duration longer than zero. */
  readonly interval?: Duration.Input | undefined
  /**
   * Node classes ComfyUI must have before it counts as ready, such as the
   * custom nodes the workflows to come use. Left out, any answer will do.
   */
  readonly nodeClasses?: ReadonlyArray<string> | undefined
}

/**
 * How long `drainWhenIdle` waits.
 *
 * @since 0.0.4
 * @category models
 */
export interface DrainOptions {
  /**
   * How long to wait for the queue to empty before failing with `NotIdle`.
   * Defaults to 5 minutes; it must be a finite duration longer than zero.
   */
  readonly timeout?: Duration.Input | undefined
}

/**
 * ComfyUI was not ready within `timeout`. `lastError` is why the last check
 * failed when ComfyUI did not answer it; `missingNodeClasses` the node classes the
 * last answer lacked. Both are empty when no check ended in time, as when
 * ComfyUI took the connection and never answered.
 *
 * @since 0.0.4
 * @category errors
 */
export class NotReady extends Schema.TaggedError<NotReady, { readonly brand: unique symbol }>()("NotReady", {
  timeout: Schema.Duration,
  lastError: Schema.optional(ComfyRequestError),
  missingNodeClasses: Schema.Array(Schema.String)
}) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    return `ComfyUI ${readinessMessage(this)}`
  }
}

/**
 * ComfyUI's queue did not empty within `timeout`. `queue` is the queue as it
 * was last read, with the ids of what runs and what waits, when it was read
 * at all.
 *
 * @since 0.0.4
 * @category errors
 */
export class NotIdle extends Schema.TaggedError<NotIdle, { readonly brand: unique symbol }>()("NotIdle", {
  timeout: Schema.Duration,
  queue: Schema.optional(Queue)
}) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    return `ComfyUI's queue did not empty within ${Duration.format(this.timeout)}${queueSummary(this.queue)}`
  }
}

/**
 * The errors a warm-up run fails with: `Run`'s.
 *
 * @since 0.0.4
 * @category models
 */
export type WarmupError = ComfyRequestError | PromptValidationError | PromptNotFound | RunFailed | RunInterrupted

/**
 * Waits until the ComfyUI `ComfyClient` reaches answers `GET /api/object_info`
 * with every class of `nodeClasses`: at once, then every `interval`, for at most
 * `timeout` in all. A check ComfyUI does not answer (nothing listens yet, or
 * a proxy in front answers 502) is tried again; when time runs out it fails
 * with `NotReady`, saying what the last check found.
 *
 * **Example** (Waiting for a ComfyUI that has the nodes a workflow needs)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyLifecycle } from "effect-comfy"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * const ready = ComfyLifecycle.waitUntilReady({ timeout: "2 minutes", nodeClasses: ["KSampler", "SaveImage"] })
 *
 * await Effect.runPromise(Effect.provide(ready, FakeComfy.layerClient)) // => undefined
 * ```
 *
 * @since 0.0.4
 * @category lifecycle
 */
export const waitUntilReady = Effect.fnUntraced(function* (
  options?: ReadyOptions
): Effect.fn.Return<void, NotReady, ComfyClient> {
  const settings = yield* readySettings(options)
  const comfy = yield* ComfyClient
  return yield* untilReady(
    Effect.map(comfy("GetObjectInfo", {}), (info) => (nodeClass: string) => Record.has(info, nodeClass)),
    settings,
    (last) =>
      new NotReady({
        timeout: settings.timeout,
        ...Option.match(last.lastError, { onNone: () => ({}), onSome: (lastError) => ({ lastError }) }),
        missingNodeClasses: last.missingNodeClasses
      })
  )
})

/**
 * Runs each workflow to its end, one after the other, so that ComfyUI has
 * loaded what they use before the first real run. ComfyUI loads a model only
 * when a workflow's loader node runs, and moves it to the GPU only when a
 * node such as a sampler needs it there; it has no request that loads a
 * model alone. So a warm-up workflow is a small one that uses the models to
 * come: one sampling step at a small size, its images previewed
 * (`PreviewImage`, which writes to the temp folder) rather than saved.
 * ComfyUI caches each node's result, so a workflow run again does nothing.
 * It fails as the first run that fails does.
 *
 * **Example** (Warming up with one small run)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyLifecycle } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const warm = Effect.gen(function* () {
 *   yield* ComfyLifecycle.warmup([Samples.txt2img])
 *   return yield* (yield* FakeComfy.Fake).submittedWorkflows
 * })
 *
 * await Effect.runPromise(Effect.provide(warm, FakeComfy.layerClient)) // => [Samples.txt2img]
 * ```
 *
 * @since 0.0.4
 * @category lifecycle
 */
export const warmup = Effect.fnUntraced(function* (
  workflows: ReadonlyArray<ApiWorkflow>
): Effect.fn.Return<void, WarmupError, ComfyClient> {
  const comfy = yield* ComfyClient
  yield* Effect.forEach(workflows, (workflow) => Stream.runDrain(comfy("Run", { workflow })), { discard: true })
})

/**
 * Waits until nothing runs and nothing waits in ComfyUI's queue (read with
 * `QueueStatus`: now, then after every change), for at most `timeout`, then
 * fails with `NotIdle` and the queue as it last read it. It fails with
 * `ComfyRequestError` when ComfyUI stops answering, as `QueueStatus` does.
 * Over a pool it counts only the backends that answer: use `leave` of
 * `PoolLifecycle` (`effect-comfy/pool`) for each of them there.
 *
 * ComfyUI cannot refuse prompts, so draining it is up to what sends them:
 * stop taking work first, then wait. `layer` does it in that order for the
 * layers built on it.
 *
 * **Example** (Waiting for a busy ComfyUI to finish)
 *
 * ```ts import.meta.vitest
 * import { Effect, Fiber } from "effect"
 * import { ComfyClient, ComfyLifecycle } from "effect-comfy"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * // A prompt that stays in the queue until the fake is told to run it.
 * const waits = { "1": { class_type: "Waits", inputs: {} }, "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } } }
 *
 * const drained = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   yield* comfy("QueuePrompt", { workflow: waits })
 *   const drain = yield* Effect.forkChild(ComfyLifecycle.drainWhenIdle({ timeout: "1 minute" }))
 *   yield* (yield* FakeComfy.Fake).release
 *   return yield* Fiber.join(drain)
 * })
 *
 * await Effect.runPromise(Effect.provide(drained, FakeComfy.layerClient)) // => undefined
 * ```
 *
 * @since 0.0.4
 * @category lifecycle
 */
export const drainWhenIdle = Effect.fnUntraced(function* (
  options?: DrainOptions
): Effect.fn.Return<void, NotIdle | ComfyRequestError, ComfyClient> {
  const timeout = yield* drainTimeout(options)
  const comfy = yield* ComfyClient
  const seen = yield* Ref.make(Option.none<Queue>())
  return yield* untilEmpty(ifRunning(comfy("QueueStatus")), seen).pipe(
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.flatMap(Ref.get(seen), (queue) =>
          Effect.fail(
            new NotIdle({
              timeout,
              ...Option.match(queue, { onNone: () => ({}), onSome: (last) => ({ queue: last }) })
            })
          )
        )
    })
  )
})

/**
 * What `layer` does as it starts and as it stops.
 *
 * @since 0.0.4
 * @category models
 */
export interface LayerOptions {
  /** How to wait until ComfyUI is ready. */
  readonly ready?: ReadyOptions | undefined
  /** The workflows to warm up with, once ready. None by default. */
  readonly warmup?: ReadonlyArray<ApiWorkflow> | undefined
  /** How long to wait for the queue to empty as the layer stops, or `false` not to wait. */
  readonly drain?: DrainOptions | false | undefined
}

/**
 * A worker's life around one ComfyUI: as the layer is built it waits until
 * ComfyUI is ready, then warms it up, failing with `NotReady` or the first
 * warm-up run's error; as it is released it drains ComfyUI. A layer built on
 * it (a `ComfyHost` serving the same ComfyUI, a queue consumer) starts once
 * ComfyUI is ready and stops taking work before the drain starts, since a
 * layer is released before the layers it was built on. A drain that runs
 * out of time, or a ComfyUI that stops answering, is logged as a warning:
 * the layer still closes. A layer interrupted while it starts stops waiting
 * at once, and drains nothing.
 *
 * **Example** (A worker that serves once ComfyUI is ready)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer } from "effect"
 * import { ComfyClient, ComfyLifecycle } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * // In a worker: the layer that takes work (a ComfyHost, a queue consumer), with this provided to it.
 * const Worker = ComfyLifecycle.layer({ ready: { timeout: "5 minutes" }, warmup: [Samples.txt2img] })
 *
 * const program = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return (yield* comfy("GetQueue")).running.length
 * })
 *
 * await Effect.runPromise(Effect.provide(program, Worker.pipe(Layer.provideMerge(FakeComfy.layerClient)))) // => 0
 * ```
 *
 * @since 0.0.4
 * @category layers
 */
export const layer = (options: LayerOptions = {}): Layer.Layer<never, NotReady | WarmupError, ComfyClient> =>
  Layer.effectDiscard(
    Effect.acquireRelease(
      Effect.andThen(waitUntilReady(options.ready), warmup(options.warmup ?? [])),
      () =>
        options.drain === false
          ? Effect.void
          : drainWhenIdle(options.drain).pipe(
              Effect.catch((error) => Effect.logWarning("ComfyUI was not drained before the layer closed", error))
            ),
      // Starting up takes minutes, and a worker told to stop meanwhile must stop.
      { interruptible: true }
    )
  )
