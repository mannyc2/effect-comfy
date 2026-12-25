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
 * `reduce` stays pure: what it knows besides the event comes as options. When
 * each event arrived (`at`) gives `startedAt`, `elapsedMs`, `runningSince`,
 * `nodeStartedAt`, `nodeMs`, `stepsPerSecond` and `otherProgress`; `fold` reads
 * it from Effect's `Clock`. The workflow the prompt runs gives `currentNodeClass`,
 * `currentNodeTitle` and `overallProgress`; `fold` also finds it in the `Queued`
 * event of a `RunTemplate` that was asked for it. Without them those fields stay
 * out, as they do in a snapshot an older version wrote.
 *
 * `overallProgress` is the share of the prompt's work done, from 0 to 1. Each
 * node of the workflow counts once, and a node that reports steps counts as
 * many as its steps; cached nodes count as done. ComfyUI says how many steps
 * a node takes only once the node starts, so when a node first reports them
 * the share already done is kept and what is left of the bar is shared among
 * the work left: the bar never moves back, and from then on it moves with the
 * steps. Of nodes that run at the same time, each one's steps count, from the
 * states ComfyUI reports (`ProgressState`); from a version that reports none,
 * only those of `currentNodeId` do. A node that leads to no output never runs,
 * so the bar reaches 1 when the prompt succeeds.
 *
 * A node inside a loop counts once too, however many turns the loop takes:
 * ComfyUI does not say how many there will be, so the bar waits while they run,
 * and the node is done when the node that starts the loop is, after the last
 * turn. In the same way a node that expands into others counts once, when they
 * have ended, and the steps of those others do not count.
 *
 * @since 0.0.2
 */
import { Array, Clock, Effect, Match, Number, Option, Record, Ref, Result, Schema, Stream, Struct } from "effect"
import { RunFailed, RunInterrupted } from "./ComfyError.ts"
import { HistoryEntry, NodeErrors, NodeFailure, NodeProgress, Outputs, PromptId, RunEvent } from "./ComfySchema.ts"
import { runningNodes, shownAs } from "./internal/runningNodes.ts"
import { nodeOf } from "./internal/workflowNode.ts"
import type { ApiWorkflow } from "./workflow/ApiWorkflow.ts"

/**
 * The lifecycle phase of a tracked prompt.
 *
 * @since 0.0.2
 * @category models
 */
export const Status = Schema.Literals(["idle", "queued", "running", "succeeded", "failed", "interrupted"])

/**
 * @since 0.0.2
 * @category models
 */
export type Status = typeof Status.Type

/**
 * The latest step progress a node reported, `nodeId` being ComfyUI's id for it (a
 * loop's copy of a node has its own). A fold that knows when each event arrived
 * also keeps the bar's first reading, `firstValue` at `firstAt` (milliseconds
 * since the epoch), which the step rate is counted from.
 *
 * @since 0.0.2
 * @category models
 */
export const Progress = Schema.Struct({
  nodeId: Schema.NullOr(Schema.String),
  value: Schema.Finite,
  max: Schema.Finite,
  firstValue: Schema.optional(Schema.Finite),
  firstAt: Schema.optional(Schema.Finite)
})

/**
 * @since 0.0.2
 * @category models
 */
export type Progress = typeof Progress.Type

/**
 * A snapshot of a prompt's state as it moves from queued to finished.
 *
 * Besides what the events say:
 *
 * - `finishedNodes`: the nodes that ran to the end, in the order they did
 *   (the cached ones are `cachedNodes`).
 * - `currentNodeClass`, `currentNodeTitle`: the running node's class and
 *   title, from the workflow.
 * - `overallProgress`: the share of the prompt's work done, from 0 to 1, from
 *   the workflow (the module doc says how it is weighed).
 * - `startedAt`: when the prompt was first seen running, in milliseconds
 *   since the epoch.
 * - `elapsedMs`: from `startedAt` to the latest event, or to the end.
 * - `runningSince`: when each node that is running was first seen running, by
 *   its id in the workflow, in milliseconds since the epoch. ComfyUI runs
 *   nodes that wait on something else, as API nodes do, at the same time.
 * - `nodeStartedAt`: the same for `currentNodeId`, while it runs.
 * - `nodeMs`: how long each node ran, by its id in the workflow, in
 *   milliseconds, from the states ComfyUI reports (`ProgressState`). From a
 *   version that reports none, a node runs until the next one starts. A node
 *   ComfyUI ran more than once, or copied for each turn of a loop, has the time
 *   of every run, and one that expands into others, as a loop does, runs until
 *   they have. Nodes that ran at the same time each have their whole time, so
 *   the times can add up to more than `elapsedMs`. A running node is not in it
 *   until it stops, and a cached node, which did not run, never is.
 *
 *   What ComfyUI sent while the WebSocket was down is lost. A node that ended
 *   then counts as running until the first event after, one that started then
 *   counts from that event, and one that did both is not in `nodeMs`.
 * - `stepsPerSecond`: the steps per second of the node `progress` shows,
 *   counted from the first step it reported, so the time before it (a sampler
 *   loading its model) does not count. It needs two readings at different
 *   times. When nodes that run at the same time both report steps, `progress`
 *   shows the one that did last, and the rate is over that one's own readings.
 * - `otherProgress`: the latest progress of each running node that `progress`
 *   does not show, kept so that its rate goes on when it reports again. A node
 *   leaves it once it stops, so it holds no more than the nodes running at one
 *   time, however long a loop is, and it is absent when there is none.
 *
 * @since 0.0.2
 * @category models
 */
export const PromptState = Schema.Struct({
  status: Status,
  promptId: Schema.optional(PromptId),
  queueNumber: Schema.optional(Schema.Finite),
  nodeErrors: Schema.optional(NodeErrors),
  cachedNodes: Schema.Array(Schema.String),
  finishedNodes: Schema.optional(Schema.Array(Schema.String)),
  currentNodeId: Schema.optional(Schema.String),
  currentNodeClass: Schema.optional(Schema.String),
  currentNodeTitle: Schema.optional(Schema.String),
  progress: Schema.optional(Progress),
  otherProgress: Schema.optional(Schema.Array(Progress)),
  stepsPerSecond: Schema.optional(Schema.Finite),
  overallProgress: Schema.optional(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
  startedAt: Schema.optional(Schema.Finite),
  elapsedMs: Schema.optional(Schema.Finite),
  runningSince: Schema.optional(Schema.Record(Schema.String, Schema.Finite)),
  nodeStartedAt: Schema.optional(Schema.Finite),
  nodeMs: Schema.optional(Schema.Record(Schema.String, Schema.Finite)),
  nodes: Schema.Record(Schema.String, NodeProgress),
  previewCount: Schema.Int,
  outputs: Outputs,
  failure: Schema.optional(NodeFailure),
  interruptedNodeId: Schema.optional(Schema.String)
})

/**
 * @since 0.0.2
 * @category models
 */
export type PromptState = typeof PromptState.Type

/**
 * What `reduce` and `fail` know besides the event. Each one left out leaves
 * out the fields it gives.
 *
 * @since 0.0.4
 * @category models
 */
export interface ReduceOptions {
  /**
   * When the event arrived, in milliseconds since the epoch, as
   * `Clock.currentTimeMillis` reads it: gives `startedAt`, `elapsedMs`,
   * `runningSince`, `nodeStartedAt`, `nodeMs`, `stepsPerSecond` and
   * `otherProgress`.
   */
  readonly at?: number | undefined
  /**
   * The workflow the prompt runs, in the API format: gives
   * `currentNodeClass`, `currentNodeTitle` and `overallProgress`.
   */
  readonly workflow?: ApiWorkflow | undefined
}

/**
 * The snapshot before any event has arrived.
 *
 * @since 0.0.2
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
const withoutProgress = (state: PromptState): PromptState => Struct.omit(state, ["progress", "stepsPerSecond"])
const withoutRunning = (state: PromptState): PromptState =>
  Struct.omit(state, [
    "currentNodeId",
    "currentNodeClass",
    "currentNodeTitle",
    "progress",
    "otherProgress",
    "stepsPerSecond"
  ])

// `finishedNodes` with `nodes` added, each once; nothing when none is new.
const finishing = (state: PromptState, nodes: ReadonlyArray<string>): Partial<PromptState> =>
  Array.isReadonlyArrayNonEmpty(nodes) ? { finishedNodes: Array.union(state.finishedNodes ?? [], nodes) } : {}

// Whether ComfyUI last reported the node running, or waiting for an input it
// asked for once it had started, which leaves it out of the reports.
const reportedRunning = (state: PromptState, id: string): boolean =>
  Option.exists(Record.get(state.nodes, id), (node) => node.state === "running")

const toNodeFailure = ({
  exceptionType,
  message,
  nodeId,
  classType
}: {
  readonly nodeId?: string | undefined
  readonly classType?: string | undefined
  readonly exceptionType?: string | undefined
  readonly message: string
}): NodeFailure => ({
  ...(nodeId === undefined ? {} : { nodeId }),
  ...(classType === undefined ? {} : { classType }),
  ...(exceptionType === undefined ? {} : { exceptionType }),
  message
})

// What the event itself says.
const apply = (state: PromptState, event: RunEvent): PromptState =>
  RunEvent.match(event, {
    Queued: ({ nodeErrors, queueNumber, promptId }): PromptState => ({
      ...state,
      status: "queued",
      promptId,
      queueNumber,
      ...(nodeErrors === undefined ? {} : { nodeErrors })
    }),
    Started: ({ promptId }): PromptState => ({
      ...state,
      status: "running",
      promptId
    }),
    // ComfyUI sends it once the prompt has started, which a watch that began
    // later did not see.
    Cached: ({ nodes, promptId }): PromptState => ({
      ...state,
      status: "running",
      promptId,
      cachedNodes: Array.dedupe([...state.cachedNodes, ...nodes])
    }),
    // The node before has finished, unless ComfyUI reports that it runs on: one
    // that waits on an API does while others run.
    Executing: ({ nodeId, promptId }): PromptState => ({
      ...withoutProgress(state),
      status: "running",
      promptId,
      currentNodeId: nodeId,
      ...finishing(
        state,
        state.currentNodeId === undefined ||
          state.currentNodeId === nodeId ||
          reportedRunning(state, state.currentNodeId)
          ? []
          : [state.currentNodeId]
      )
    }),
    // A watch that began while the node ran saw no `Executing` for it.
    Progress: ({ max, nodeId, promptId, value }): PromptState => ({
      ...Struct.omit(state, ["stepsPerSecond"]),
      status: "running",
      promptId,
      ...(state.currentNodeId === undefined && nodeId !== null ? { currentNodeId: nodeId } : {}),
      progress: { nodeId, value, max }
    }),
    // ComfyUI reports a cached node finished too.
    ProgressState: ({ nodes, promptId }): PromptState => ({
      ...state,
      status: "running",
      promptId,
      nodes: { ...state.nodes, ...nodes },
      ...finishing(
        state,
        Array.filter(
          Record.keys(Record.filter(nodes, (node) => node.state === "finished")),
          (id) => !Array.contains(state.cachedNodes, id)
        )
      )
    }),
    Preview: ({ promptId }): PromptState => ({
      ...state,
      status: "running",
      promptId,
      previewCount: state.previewCount + 1
    }),
    Executed: ({ nodeId, output, promptId }): PromptState => ({
      ...state,
      status: "running",
      promptId,
      outputs: { ...state.outputs, [nodeId]: output }
    }),
    Succeeded: ({ outputs, promptId }): PromptState => ({
      ...withoutRunning(state),
      status: "succeeded",
      promptId,
      outputs,
      ...finishing(state, state.currentNodeId === undefined ? [] : [state.currentNodeId])
    })
  })

// The running node's class and title, read again only when the node changes.
const named = (before: PromptState, after: PromptState, workflow: ApiWorkflow | undefined): PromptState => {
  const current = after.currentNodeId
  if (current === undefined || (current === before.currentNodeId && after.currentNodeClass !== undefined)) {
    return after
  }
  const unnamed = Struct.omit(after, ["currentNodeClass", "currentNodeTitle"])
  return Option.match(workflow === undefined ? Option.none() : nodeOf(workflow, current), {
    onNone: () => unnamed,
    onSome: ({ _meta: meta, class_type: classType }): PromptState => ({
      ...unnamed,
      currentNodeClass: classType,
      ...(meta?.title === undefined ? {} : { currentNodeTitle: meta.title })
    })
  })
}

type Bar = Pick<Progress, "value" | "max">

// The latest bar of a node of the workflow, when it has one that counts. Nodes
// that run at the same time take turns in `progress`, so the bar of one it does
// not show is read from the states.
const barOf = (state: PromptState, id: string): Bar | undefined => {
  const { currentNodeId, nodes, progress } = state
  const shown = id === currentNodeId && (progress?.nodeId === null || progress?.nodeId === id) ? progress : undefined
  return Option.getOrUndefined(
    Array.findFirst([...Array.fromNullishOr(shown), ...Option.toArray(Record.get(nodes, id))], (bar) => bar.max > 0)
  )
}

// The nodes whose work is done. A node inside a loop never runs by its own id,
// only as the copies the loop makes of it, and ComfyUI does not say how many
// turns there will be: it is done once the node that starts the loop is, which
// runs until the last turn has ended.
const doneNodes = (state: PromptState): ReadonlySet<string> => {
  const ended = new Set([...state.cachedNodes, ...(state.finishedNodes ?? [])])
  const copies = Array.filter(
    Record.values(state.nodes),
    ({ realNodeId }) => realNodeId !== undefined && ended.has(realNodeId)
  )
  return new Set([...ended, ...Array.map(copies, ({ displayNodeId, nodeId }) => displayNodeId ?? nodeId)])
}

// The work a node has left, in weights: its steps left, or one while it has
// no bar.
const workLeft = (bar: Bar | undefined): number => (bar === undefined ? 1 : Math.max(0, bar.max - bar.value))

// One that names no node is the running node's, as the one before is.
const ofAnotherNode = (before: Progress, after: Progress): boolean =>
  before.nodeId !== null && after.nodeId !== null && before.nodeId !== after.nodeId

// A node's bar that is not its bar before: of another length, or one that
// started again.
const isRestarted = (before: Bar, after: Bar): boolean => before.max !== after.max || after.value < before.value

const isNewBar = (before: Progress | undefined, after: Progress): boolean =>
  before === undefined || ofAnotherNode(before, after) || isRestarted(before, after)

// The share done once `left` goes down to `leftAfter`: work done takes its
// part of what was left of the bar, and work that turns up takes nothing back.
const moved = (share: number, left: number, leftAfter: number): number =>
  left > leftAfter ? Math.min(1, share + ((1 - share) * (left - leftAfter)) / left) : share

// Weighs what an event tells in two steps, since one report can end some nodes
// and give others a bar. The nodes that ended take their share of the work
// known before. Then each step takes its share, measured with what the event
// tells: the work left before a bar's first reading counts that bar whole, so
// that the reading moves the bar by its steps alone. When a bar goes away while
// its node runs on, the work left before counts without it too: the node's
// steps left are not done.
const weighed = (before: PromptState, after: PromptState, workflow: ApiWorkflow): PromptState => {
  if (after.status === "succeeded") {
    return { ...after, overallProgress: 1 }
  }
  const doneBefore = doneNodes(before)
  const doneAfter = doneNodes(after)
  const open = Array.filter(Record.keys(workflow), (id) => !doneBefore.has(id))
  const stillOpen = Array.filter(open, (id) => !doneAfter.has(id))
  const leftOf = (ids: ReadonlyArray<string>): number =>
    Number.sumAll(Array.map(ids, (id) => workLeft(barOf(before, id))))
  const ended = moved(before.overallProgress ?? 0, leftOf(open), leftOf(stillOpen))
  const steps = Array.map(stillOpen, (id) => {
    const barBefore = barOf(before, id)
    const bar = barOf(after, id)
    const isFirst = bar !== undefined && (barBefore === undefined || isRestarted(barBefore, bar))
    return {
      left: isFirst ? bar.max : workLeft(bar === undefined ? undefined : barBefore),
      leftAfter: workLeft(bar)
    }
  })
  const left = Number.sumAll(Array.map(steps, (step) => step.left))
  const leftAfter = Number.sumAll(Array.map(steps, (step) => step.leftAfter))
  return { ...after, overallProgress: moved(ended, left, leftAfter) }
}

// Starts the clock of each node that began to run, and adds the time of each
// that stopped. An event whose time is not known does neither.
const nodesTimed = (
  before: PromptState,
  after: PromptState,
  running: ReadonlyArray<string>,
  at: number | undefined
): PromptState => {
  // A watch that began while a loop ran may know a copy by its own id only.
  const since = Array.map(
    Record.toEntries(before.runningSince ?? {}),
    ([id, start]) => [shownAs(after.nodes, id), start] as const
  )
  const [runningOn, stopped] = Array.partition(since, (entry) =>
    Array.contains(running, entry[0]) ? Result.succeed(entry) : Result.fail(entry)
  )
  const started =
    at === undefined
      ? []
      : Array.map(
          Array.difference(
            running,
            Array.map(runningOn, ([id]) => id)
          ),
          (id) => [id, at] as const
        )
  const runningSince = Record.fromEntries([...runningOn, ...started])
  const nodeMs = Array.reduce(at === undefined ? [] : stopped, before.nodeMs ?? {}, (times, [id, start]) =>
    Record.set(times, id, Option.getOrElse(Record.get(times, id), () => 0) + Math.max(0, (at ?? start) - start))
  )
  const nodeStartedAt = Option.flatMap(Option.fromNullishOr(after.currentNodeId), (id) =>
    Record.get(runningSince, shownAs(after.nodes, id))
  )
  return {
    ...Struct.omit(after, ["nodeStartedAt", "runningSince"]),
    ...(Record.isEmptyRecord(runningSince) ? {} : { runningSince }),
    ...(Option.isNone(nodeStartedAt) ? {} : { nodeStartedAt: nodeStartedAt.value }),
    ...(Record.isEmptyReadonlyRecord(nodeMs) ? {} : { nodeMs })
  }
}

// The bars known before an event of the nodes that run on after it, but for the
// one `progress` shows. A node is told by ComfyUI's id, not the workflow's:
// each copy a loop makes of a node has a bar of its own.
const barsBeside = (before: PromptState, after: PromptState, event: RunEvent): ReadonlyArray<Progress> => {
  const { nodes } = RunEvent.guards.ProgressState(event) ? event : after
  const runsOn = (id: string): boolean =>
    Record.isEmptyReadonlyRecord(after.nodes)
      ? id === after.currentNodeId
      : Option.exists(Record.get(nodes, id), ({ state }) => state === "running")
  return after.status === "running"
    ? Array.filter(
        [...(before.otherProgress ?? []), ...Array.fromNullishOr(before.progress)],
        (bar) =>
          bar.nodeId !== null &&
          runsOn(bar.nodeId) &&
          (after.progress === undefined || ofAnotherNode(bar, after.progress))
      )
    : []
}

const timed = (before: PromptState, after: PromptState, event: RunEvent, at: number): PromptState => {
  const startedAt = after.startedAt ?? (after.status === "running" ? at : undefined)
  const clock = startedAt === undefined ? {} : { startedAt, elapsedMs: Math.max(0, at - startedAt) }
  const beside = barsBeside(before, after, event)
  const known = {
    ...Struct.omit(after, ["otherProgress"]),
    ...clock,
    ...(Array.isReadonlyArrayNonEmpty(beside) ? { otherProgress: beside } : {})
  }
  const progress = after.progress
  if (!RunEvent.guards.Progress(event) || progress === undefined) {
    return known
  }
  const earlier = Option.getOrUndefined(
    Array.findFirst(
      [...Array.fromNullishOr(before.progress), ...(before.otherProgress ?? [])],
      (bar) => !isNewBar(bar, progress)
    )
  )
  const first =
    earlier?.firstAt === undefined
      ? { firstValue: progress.value, firstAt: at }
      : { firstValue: earlier.firstValue ?? earlier.value, firstAt: earlier.firstAt }
  const steps = progress.value - first.firstValue
  const seconds = (at - first.firstAt) / 1000
  return {
    ...known,
    progress: { ...progress, ...first },
    ...(steps > 0 && seconds > 0 ? { stepsPerSecond: steps / seconds } : {})
  }
}

/**
 * Folds one `RunEvent` into a `PromptState` snapshot. `options` give what the
 * event does not: when it arrived and the workflow the prompt runs.
 *
 * **Example** (Tracking progress across a prompt's events)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { ComfySchema, PromptState } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const events = [
 *   ComfySchema.RunEvent.cases.Queued.make({ promptId, queueNumber: 0 }),
 *   ComfySchema.RunEvent.cases.Started.make({ promptId }),
 *   ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
 *   ComfySchema.RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 10, max: 20 }),
 *   ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: { "9": { text: ["done"] } } })
 * ]
 *
 * const final = Array.reduce(events, PromptState.initial, (state, event) => PromptState.reduce(state, event))
 * final.status // => "succeeded"
 * final.outputs // => { "9": { text: ["done"] } }
 * ```
 *
 * **Example** (Naming the running node, timing it, and weighing the whole prompt)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { ComfySchema, PromptState } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const workflow = {
 *   "4": { class_type: "CheckpointLoaderSimple", inputs: {} },
 *   "3": { class_type: "KSampler", inputs: {}, _meta: { title: "Sampler" } }
 * }
 * const events: ReadonlyArray<readonly [at: number, event: ComfySchema.RunEvent]> = [
 *   [0, ComfySchema.RunEvent.cases.Started.make({ promptId })],
 *   [0, ComfySchema.RunEvent.cases.Cached.make({ promptId, nodes: ["4"] })],
 *   [100, ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
 *   [2000, ComfySchema.RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 })],
 *   [3000, ComfySchema.RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 3, max: 4 })]
 * ]
 *
 * const state = Array.reduce(events, PromptState.initial, (state, [at, event]) =>
 *   PromptState.reduce(state, event, { at, workflow })
 * )
 * state.currentNodeTitle // => "Sampler"
 * state.elapsedMs // => 3000
 * state.stepsPerSecond // => 2
 * // The cached loader is half the nodes; the sampler's 4 steps share the other half.
 * state.overallProgress // => 0.875
 *
 * const done = ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
 * PromptState.reduce(state, done, { at: 3600 }).nodeMs // => { "3": 3500 }
 * ```
 *
 * @since 0.0.2
 * @category reducers
 */
export const reduce = (state: PromptState, event: RunEvent, options?: ReduceOptions): PromptState => {
  const workflow = options?.workflow
  const at = options?.at
  const after = named(state, apply(state, event), workflow)
  const weighedAfter = workflow === undefined ? after : weighed(state, after, workflow)
  const running = runningNodes(event, {
    running: Record.keys(state.runningSince ?? {}),
    current: after.currentNodeId,
    nodes: after.nodes
  })
  const nodesAfter = nodesTimed(state, weighedAfter, running, at)
  return at === undefined ? nodesAfter : timed(state, nodesAfter, event, at)
}

/**
 * Records a terminal `RunFailed` or `RunInterrupted` error on a `PromptState`.
 * Given when the error arrived (`at`), it ends `elapsedMs` there, and the time
 * of each node that was running.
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
 * @since 0.0.2
 * @category reducers
 */
export const fail = (
  state: PromptState,
  error: RunFailed | RunInterrupted,
  options?: Pick<ReduceOptions, "at">
): PromptState => {
  const at = options?.at
  const ended = nodesTimed(state, withoutRunning(state), [], at)
  const stopped =
    at === undefined || state.startedAt === undefined
      ? ended
      : { ...ended, elapsedMs: Math.max(0, at - state.startedAt) }
  return Match.valueTags(error, {
    RunFailed: (failed): PromptState => ({
      ...stopped,
      status: "failed",
      promptId: failed.promptId,
      failure: toNodeFailure(failed)
    }),
    RunInterrupted: (interrupted): PromptState => ({
      ...stopped,
      status: "interrupted",
      promptId: interrupted.promptId,
      ...(interrupted.nodeId === undefined ? {} : { interruptedNodeId: interrupted.nodeId })
    })
  })
}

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
 *   queueNumber: 4,
 *   outputs: { "9": { text: ["ok"] } }
 * })
 *
 * PromptState.fromHistory(entry).status // => "succeeded"
 * ```
 *
 * @since 0.0.2
 * @category constructors
 */
export const fromHistory = (entry: HistoryEntry): PromptState =>
  HistoryEntry.match(entry, {
    Succeeded: ({ queueNumber, outputs, promptId }): PromptState => ({
      ...initial,
      status: "succeeded",
      promptId,
      queueNumber,
      outputs
    }),
    Failed: (failed): PromptState => ({
      ...initial,
      status: "failed",
      promptId: failed.promptId,
      queueNumber: failed.queueNumber,
      outputs: failed.outputs,
      failure: toNodeFailure(failed)
    }),
    Interrupted: ({ nodeId, queueNumber, outputs, promptId }): PromptState => ({
      ...initial,
      status: "interrupted",
      promptId,
      queueNumber,
      outputs,
      ...(nodeId === undefined ? {} : { interruptedNodeId: nodeId })
    })
  })

const isTerminalRunError = (error: unknown): error is RunFailed | RunInterrupted =>
  Schema.is(RunFailed)(error) || Schema.is(RunInterrupted)(error)

// A snapshot, and the workflow it is weighed by, once that is known.
interface Folded {
  readonly state: PromptState
  readonly workflow: ApiWorkflow | undefined
}

const workflowIn = (event: RunEvent): ApiWorkflow | undefined =>
  RunEvent.guards.Queued(event) ? event.workflow : undefined

/**
 * Folds a `RunEvent` stream into a stream of `PromptState` snapshots, starting
 * with `initial`, emitting the updated snapshot after each event, and folding
 * terminal `RunFailed` or `RunInterrupted` stream errors into a final
 * snapshot. Other errors (such as `ComfyRequestError` or `PromptNotFound`)
 * remain in the stream's error channel. Each event is timed by Effect's
 * `Clock` as it arrives; give the `workflow` the prompt runs to name its
 * nodes and weigh its progress. For a workflow that is saved in ComfyUI, ask
 * `RunTemplate` for it instead (`withWorkflow`): `fold` takes it from the
 * `Queued` event, unless one is given here. A prompt that was found under its
 * `promptId`, not queued, has none there.
 *
 * **Example** (Folding a `RunEvent` stream into snapshots)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Stream } from "effect"
 * import { ComfySchema, PromptState } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const events = Stream.make(
 *   ComfySchema.RunEvent.cases.Queued.make({ promptId, queueNumber: 0 }),
 *   ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
 * )
 *
 * const statuses = Effect.runSync(
 *   Stream.runCollect(PromptState.fold(events)).pipe(Effect.map((states) => Array.map(states, (s) => s.status)))
 * )
 * statuses // => ["idle", "queued", "succeeded"]
 * ```
 *
 * **Example** (A saved workflow, whose `Queued` event carries it)
 *
 * ```ts import.meta.vitest
 * import { Array, Effect, Stream } from "effect"
 * import { ComfySchema, PromptState } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const workflow = {
 *   "3": { class_type: "KSampler", inputs: {}, _meta: { title: "Sampler" } }
 * }
 * // As `comfy("RunTemplate", { source, withWorkflow: true })` sends them.
 * const events = Stream.make(
 *   ComfySchema.RunEvent.cases.Queued.make({ promptId, queueNumber: 0, workflow }),
 *   ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
 *   ComfySchema.RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 })
 * )
 *
 * const states = Effect.runSync(Stream.runCollect(PromptState.fold(events)))
 * Array.map(states, (state) => state.overallProgress) // => [undefined, 0, 0, 0.25]
 * states[3]?.currentNodeTitle // => "Sampler"
 * ```
 *
 * @since 0.0.2
 * @category streams
 */
export const fold = <E, R>(
  events: Stream.Stream<RunEvent, E | RunFailed | RunInterrupted, R>,
  options?: { readonly workflow?: ApiWorkflow | undefined }
): Stream.Stream<PromptState, Exclude<E, RunFailed | RunInterrupted>, R> => {
  const begun: Folded = { state: initial, workflow: options?.workflow }
  return Stream.unwrap(
    Effect.map(Ref.make(initial), (latest) =>
      Stream.catchIf(
        Stream.scanEffect(
          events,
          () => begun,
          ({ state, workflow: known }, event) => {
            const workflow = known ?? workflowIn(event)
            return Effect.map(Clock.currentTimeMillis, (at) => ({
              state: reduce(state, event, { at, workflow }),
              workflow
            }))
          }
        ).pipe(
          Stream.map(({ state }) => state),
          Stream.tap((state) => Ref.set(latest, state))
        ),
        (error): error is RunFailed | RunInterrupted => isTerminalRunError(error),
        (error) =>
          Stream.fromEffect(
            Effect.zipWith(Ref.get(latest), Clock.currentTimeMillis, (state, at) => fail(state, error, { at }))
          ),
        (other) => Stream.fail(other)
      )
    )
  )
}
