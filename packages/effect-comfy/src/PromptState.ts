/**
 * A prompt's live snapshot, folded from its `RunEvent` stream.
 *
 * `Run` and `WatchPrompt` emit incremental events (useful for CLIs and MCP
 * progress notifications), while UIs (Effect UI `Query.StreamService`,
 * dashboards) want the current snapshot after each event. `reduce` folds one
 * event into the snapshot, `fail` records a terminal `RunFailed` or
 * `RunInterrupted`, and `fold` turns an event stream into a snapshot stream
 * (folding terminal `RunFailed` and `RunInterrupted` stream errors into the
 * final snapshot while leaving transport/lookup errors in the error channel).
 *
 * Previews are tracked as `previewCount` rather than raw bytes so the snapshot
 * stays small and JSON-friendly for server-rendered pages and hydration; a UI
 * fetches the latest bytes from the host's `/previews/{promptId}` route using
 * `previewCount` to bust browser caches.
 *
 * @since 0.0.3
 */
import { Array, Effect, Match, Ref, Schema, Stream, Struct } from "effect"
import { RunFailed, RunInterrupted } from "./ComfyError.ts"
import { HistoryEntry, NodeFailure, NodeProgress, Outputs, PromptId, RunEvent } from "./ComfySchema.ts"

/**
 * The lifecycle phase of a tracked prompt.
 *
 * @since 0.0.3
 * @category models
 */
export const Status = Schema.Literals(["idle", "queued", "running", "succeeded", "failed", "interrupted"])

/**
 * @since 0.0.3
 * @category models
 */
export type Status = typeof Status.Type

/**
 * Step progress reported by the currently executing node.
 *
 * @since 0.0.3
 * @category models
 */
export const Progress = Schema.Struct({
  node: Schema.NullOr(Schema.String),
  value: Schema.Finite,
  max: Schema.Finite
})

/**
 * @since 0.0.3
 * @category models
 */
export type Progress = typeof Progress.Type

/**
 * A snapshot of a prompt's state as it moves from queued to finished.
 *
 * @since 0.0.3
 * @category models
 */
export const PromptState = Schema.Struct({
  status: Status,
  promptId: Schema.optional(PromptId),
  queueNumber: Schema.optional(Schema.Finite),
  nodeErrors: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  cachedNodes: Schema.Array(Schema.String),
  currentNode: Schema.optional(Schema.String),
  progress: Schema.optional(Progress),
  nodes: Schema.Record(Schema.String, NodeProgress),
  previewCount: Schema.Int,
  outputs: Outputs,
  failure: Schema.optional(NodeFailure),
  interruptedAt: Schema.optional(Schema.String)
})

/**
 * @since 0.0.3
 * @category models
 */
export type PromptState = typeof PromptState.Type

/**
 * The snapshot before any event has arrived.
 *
 * @since 0.0.3
 * @category constants
 */
export const initial: PromptState = {
  status: "idle",
  cachedNodes: [],
  nodes: {},
  previewCount: 0,
  outputs: {}
}

// Removes transient execution fields when moving to a new node or terminal state.
const withoutProgress = (state: PromptState): PromptState => Struct.omit(state, ["progress"])
const withoutRunning = (state: PromptState): PromptState => Struct.omit(state, ["currentNode", "progress"])

const toNodeFailure = ({
  exceptionType,
  message,
  nodeId,
  nodeType
}: {
  readonly nodeId?: string | undefined
  readonly nodeType?: string | undefined
  readonly exceptionType?: string | undefined
  readonly message: string
}): NodeFailure => ({
  ...(nodeId === undefined ? {} : { nodeId }),
  ...(nodeType === undefined ? {} : { nodeType }),
  ...(exceptionType === undefined ? {} : { exceptionType }),
  message
})

/**
 * Folds one `RunEvent` into a `PromptState` snapshot.
 *
 * **Example** (Tracking progress across a prompt's events)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { ComfySchema, PromptState } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const events = [
 *   ComfySchema.RunEvent.cases.Queued.make({ promptId, number: 0 }),
 *   ComfySchema.RunEvent.cases.Started.make({ promptId }),
 *   ComfySchema.RunEvent.cases.Executing.make({ promptId, node: "3" }),
 *   ComfySchema.RunEvent.cases.Progress.make({ promptId, node: "3", value: 10, max: 20 }),
 *   ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: { "9": { text: ["done"] } } })
 * ]
 *
 * const final = Array.reduce(events, PromptState.initial, (state, event) => PromptState.reduce(state, event))
 * final.status // => "succeeded"
 * final.outputs // => { "9": { text: ["done"] } }
 * ```
 *
 * @since 0.0.3
 * @category reducers
 */
export const reduce = (state: PromptState, event: RunEvent): PromptState =>
  RunEvent.match(event, {
    Queued: ({ nodeErrors, number, promptId }): PromptState => ({
      ...state,
      status: "queued",
      promptId,
      queueNumber: number,
      ...(nodeErrors === undefined ? {} : { nodeErrors })
    }),
    Started: ({ promptId }): PromptState => ({
      ...state,
      status: "running",
      promptId
    }),
    Cached: ({ nodes, promptId }): PromptState => ({
      ...state,
      promptId,
      cachedNodes: Array.dedupe([...state.cachedNodes, ...nodes])
    }),
    Executing: ({ node, promptId }): PromptState => ({
      ...withoutProgress(state),
      status: "running",
      promptId,
      currentNode: node
    }),
    Progress: ({ max, node, promptId, value }): PromptState => ({
      ...state,
      status: "running",
      promptId,
      progress: { node, value, max }
    }),
    ProgressState: ({ nodes, promptId }): PromptState => ({
      ...state,
      status: "running",
      promptId,
      nodes: { ...state.nodes, ...nodes }
    }),
    Preview: ({ promptId }): PromptState => ({
      ...state,
      status: "running",
      promptId,
      previewCount: state.previewCount + 1
    }),
    Executed: ({ node, output, promptId }): PromptState => ({
      ...state,
      status: "running",
      promptId,
      outputs: { ...state.outputs, [node]: output }
    }),
    Succeeded: ({ outputs, promptId }): PromptState => ({
      ...withoutRunning(state),
      status: "succeeded",
      promptId,
      outputs
    })
  })

/**
 * Records a terminal `RunFailed` or `RunInterrupted` error on a `PromptState`.
 *
 * **Example** (Recording a failed run)
 *
 * ```ts import.meta.vitest
 * import { ComfyError, ComfySchema, PromptState } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const failed = PromptState.fail(
 *   PromptState.initial,
 *   new ComfyError.RunFailed({ promptId, nodeId: "3", message: "Out of memory" })
 * )
 *
 * failed.status // => "failed"
 * failed.failure?.message // => "Out of memory"
 * ```
 *
 * @since 0.0.3
 * @category reducers
 */
export const fail = (state: PromptState, error: RunFailed | RunInterrupted): PromptState =>
  Match.valueTags(error, {
    RunFailed: (failed): PromptState => ({
      ...withoutRunning(state),
      status: "failed",
      promptId: failed.promptId,
      failure: toNodeFailure(failed)
    }),
    RunInterrupted: (interrupted): PromptState => ({
      ...withoutRunning(state),
      status: "interrupted",
      promptId: interrupted.promptId,
      ...(interrupted.nodeId === undefined ? {} : { interruptedAt: interrupted.nodeId })
    })
  })

/**
 * Builds a terminal `PromptState` from a `HistoryEntry`.
 *
 * **Example** (Reading a finished prompt from history)
 *
 * ```ts import.meta.vitest
 * import { ComfySchema, PromptState } from "effect-comfy"
 *
 * const entry = ComfySchema.HistoryEntry.cases.Succeeded.make({
 *   promptId: ComfySchema.PromptId.make("p1"),
 *   number: 4,
 *   outputs: { "9": { text: ["ok"] } }
 * })
 *
 * PromptState.fromHistory(entry).status // => "succeeded"
 * ```
 *
 * @since 0.0.3
 * @category constructors
 */
export const fromHistory = (entry: HistoryEntry): PromptState =>
  HistoryEntry.match(entry, {
    Succeeded: ({ number, outputs, promptId }): PromptState => ({
      ...initial,
      status: "succeeded",
      promptId,
      queueNumber: number,
      outputs
    }),
    Failed: (failed): PromptState => ({
      ...initial,
      status: "failed",
      promptId: failed.promptId,
      queueNumber: failed.number,
      outputs: failed.outputs,
      failure: toNodeFailure(failed)
    }),
    Interrupted: ({ nodeId, number, outputs, promptId }): PromptState => ({
      ...initial,
      status: "interrupted",
      promptId,
      queueNumber: number,
      outputs,
      ...(nodeId === undefined ? {} : { interruptedAt: nodeId })
    })
  })

const isTerminalRunError = (error: unknown): error is RunFailed | RunInterrupted =>
  Schema.is(RunFailed)(error) || Schema.is(RunInterrupted)(error)

/**
 * Folds a `RunEvent` stream into a stream of `PromptState` snapshots, starting
 * with `initial`, emitting the updated snapshot after each event, and folding
 * terminal `RunFailed` or `RunInterrupted` stream errors into a final
 * snapshot. Other errors (such as `ComfyRequestError` or `PromptNotFound`)
 * remain in the stream's error channel.
 *
 * **Example** (Folding a `RunEvent` stream into snapshots)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Stream } from "effect"
 * import { ComfySchema, PromptState } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const events = Stream.make(
 *   ComfySchema.RunEvent.cases.Queued.make({ promptId, number: 0 }),
 *   ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
 * )
 *
 * const statuses = Effect.runSync(
 *   Stream.runCollect(PromptState.fold(events)).pipe(Effect.map((states) => Array.map(states, (s) => s.status)))
 * )
 * statuses // => ["idle", "queued", "succeeded"]
 * ```
 *
 * @since 0.0.3
 * @category streams
 */
export const fold = <E, R>(
  events: Stream.Stream<RunEvent, E | RunFailed | RunInterrupted, R>
): Stream.Stream<PromptState, Exclude<E, RunFailed | RunInterrupted>, R> =>
  Stream.unwrap(
    Effect.map(Ref.make(initial), (latest) =>
      Stream.catchIf(
        Stream.tap(
          Stream.scan(
            events,
            () => initial,
            (state, event) => reduce(state, event)
          ),
          (state) => Ref.set(latest, state)
        ),
        (error): error is RunFailed | RunInterrupted => isTerminalRunError(error),
        (error) => Stream.fromEffect(Effect.map(Ref.get(latest), (state) => fail(state, error))),
        (other) => Stream.fail(other)
      )
    )
  )
