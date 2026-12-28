/**
 * A prompt's live snapshot, folded from its `RunEvent` stream.
 *
 * `Run` and `WatchPrompt` emit incremental events (useful for CLIs and MCP
 * progress notifications), while UIs (Effect UI `Query.StreamService`,
 * dashboards) want the current snapshot after each event. `fold` turns an
 * event stream into a snapshot stream, whose last one says how the prompt
 * ended, also when it failed or was interrupted. Code without Effect folds
 * one event at a time: `folder` starts, `step` takes an event, and `fail` the
 * error a run ended with.
 *
 * There is no snapshot before the first event, since nothing is known of the
 * prompt then: not even that it exists.
 *
 * Previews are tracked as `previewCount` rather than raw bytes so the snapshot
 * stays small and JSON-friendly for server-rendered pages and hydration; a UI
 * fetches the latest bytes from the host's `/previews/{promptId}` route using
 * `previewCount` to bust browser caches.
 *
 * `overallProgress` is the share of the prompt's work done, from 0 to 1. Each
 * node of the workflow counts once, and a node that reports steps counts as
 * many as its steps; cached nodes count as done. ComfyUI says how many steps
 * a node takes only once the node starts, so when a node first reports them
 * the share already done is kept and what is left of the bar is shared among
 * the work left: the bar never moves back, and from then on it moves with the
 * steps. Of nodes that run at the same time, each one's steps count, from the
 * states ComfyUI reports (`ProgressState`); from a version that reports none,
 * only those of the node it named last do. A node that leads to no output
 * never runs, so a prompt can succeed before the share is 1.
 *
 * A node inside a loop counts once too, however many turns the loop takes:
 * ComfyUI does not say how many there will be, so the bar waits while they run,
 * and the node is done when the node that starts the loop is, after the last
 * turn. In the same way a node that expands into others counts once, when they
 * have ended, and the steps of those others do not count.
 *
 * @since 0.0.2
 */
import { Array, Clock, Effect, Function, Number, Option, Record, Schema, Stream, Struct } from "effect"
import { RunFailed, RunInterrupted } from "./ComfyError.ts"
import { HistoryEntry, NodeErrors, NodeFailure, NodeProgress, Outputs, PromptId, RunEvent } from "./ComfySchema.ts"
import * as RunTracker from "./internal/runTracker.ts"
import type { ApiWorkflow } from "./workflow/ApiWorkflow.ts"
import { titleOf } from "./workflow/internal/inputNames.ts"

const Milliseconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))

/**
 * A node that runs, by its id in the workflow: for the copy of a node that a
 * loop makes, the node it is a copy of. `classType` and `title` come from the
 * workflow. `startedAt` is when it was first seen running, in milliseconds
 * since the epoch: absent while ComfyUI has named the node but not reported on
 * it, as right after a reconnect.
 *
 * @since 0.0.13
 * @category models
 */
export const ActiveNode = Schema.Struct({
  nodeId: Schema.String,
  classType: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.Finite)
})

/**
 * @since 0.0.13
 * @category models
 */
export type ActiveNode = typeof ActiveNode.Type

/**
 * The latest step progress a node reported, `nodeId` being ComfyUI's id for it
 * (a loop's copy of a node has its own).
 *
 * `stepsPerSecond` counts from the first reading of the bar, so the time before
 * it (a sampler loading its model) does not count, and from the second once
 * there is a third: after a load it comes too soon. It needs two readings at
 * different times. When nodes that run at the same time both report steps,
 * the progress is of the one that did last, and the rate over that one's own
 * readings.
 *
 * @since 0.0.2
 * @category models
 */
export const Progress = Schema.Struct({
  nodeId: Schema.optional(Schema.String),
  value: Schema.Finite,
  max: Schema.Finite,
  stepsPerSecond: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0)))
})

/**
 * @since 0.0.2
 * @category models
 */
export type Progress = typeof Progress.Type

/**
 * When the prompt was first seen running, in milliseconds since the epoch, and
 * how long it ran from then to the latest event, or to its end.
 *
 * @since 0.0.13
 * @category models
 */
export const Timing = Schema.Struct({ startedAt: Schema.Finite, elapsedMs: Milliseconds })

/**
 * @since 0.0.13
 * @category models
 */
export type Timing = typeof Timing.Type

const runFields = {
  promptId: PromptId,
  queueNumber: Schema.optional(Schema.Finite),
  nodeErrors: Schema.optional(NodeErrors),
  cachedNodes: Schema.Array(Schema.String),
  finishedNodes: Schema.Array(Schema.String),
  nodeMs: Schema.Record(Schema.String, Milliseconds),
  nodes: Schema.Record(Schema.String, NodeProgress),
  previewCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  outputs: Outputs
}
const endedFields = { ...runFields, timing: Schema.optional(Timing) }
const overallProgress = Schema.optional(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })))

/**
 * A snapshot of a prompt: `Queued`, `Running`, or ended as `Succeeded`,
 * `Failed` or `Interrupted`. Each has only what is true of it, so a `Failed`
 * one always has its `failure`.
 *
 * Besides what the events say:
 *
 * - `finishedNodes`: the nodes that ran to the end, in the order they did
 *   (the cached ones are `cachedNodes`).
 * - `activeNode`: the node that runs. When several do, it is the one ComfyUI
 *   named last, or another once that one has ended. Between two nodes there is
 *   none.
 * - `overallProgress`: the share of the prompt's work done, from 0 to 1, from
 *   the workflow (the module doc says how it is weighed). Absent without one,
 *   and from a prompt that ended before it was seen to run.
 * - `timing`: absent from a prompt that was only seen to end.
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
 *   then counts as running until ComfyUI next reports the nodes' states
 *   (`ProgressState`), which can be later than the first event after. One that
 *   started then counts from that report, and one that did both is not in
 *   `nodeMs`.
 *
 * @since 0.0.2
 * @category models
 */
export const PromptState = Schema.TaggedUnion({
  Queued: { promptId: PromptId, queueNumber: Schema.Finite, nodeErrors: Schema.optional(NodeErrors) },
  Running: {
    ...runFields,
    timing: Timing,
    activeNode: Schema.optional(ActiveNode),
    progress: Schema.optional(Progress),
    overallProgress
  },
  Succeeded: endedFields,
  Failed: { ...endedFields, failure: NodeFailure, overallProgress },
  Interrupted: { ...endedFields, interruptedNodeId: Schema.optional(Schema.String), overallProgress }
}).annotate({
  message:
    "Expected a PromptState, which has a _tag. One with a status instead was written by effect-comfy 0.0.12 or older: read the prompt from ComfyUI again"
})

/**
 * @since 0.0.2
 * @category models
 */
export type PromptState = typeof PromptState.Type

/**
 * The union's own functions, to tell its cases apart: `match` takes a function
 * for each, `matchOrElse` for some, and `guards` and `isAnyOf` narrow.
 *
 * @since 0.0.13
 * @category matching
 */
export const { cases, guards, isAnyOf, match, matchOrElse } = PromptState

/**
 * A snapshot of a prompt that ended.
 *
 * @since 0.0.13
 * @category models
 */
export type Terminal = Exclude<PromptState, typeof cases.Queued.Type | typeof cases.Running.Type>

/**
 * What `fold` and `folder` know besides the events. The `workflow` the prompt
 * runs, in the API format, names the running node and weighs the overall
 * progress. A `RunTemplate` run with `withWorkflow` tells it itself.
 *
 * @since 0.0.13
 * @category models
 */
export interface FoldOptions {
  readonly workflow?: ApiWorkflow | undefined
}

/**
 * A fold between two events: the snapshot, which is absent before the first,
 * and what the next event is read with. Only `state` is meant to be sent or
 * stored.
 *
 * @since 0.0.13
 * @category models
 */
export interface Folder<State extends PromptState | undefined = PromptState | undefined> {
  readonly state: State
  /** What the run has done so far, which a `Queued` snapshot does not show. */
  readonly gathered: Gathered
  readonly tracker: RunTracker.Tracker
}

type Queued = typeof cases.Queued.Type
type Running = typeof cases.Running.Type
type Gathered = Pick<Running, "finishedNodes" | "nodeMs" | "outputs" | "overallProgress" | "previewCount" | "progress">

const nothing: Gathered = { finishedNodes: [], nodeMs: {}, outputs: {}, previewCount: 0 }

const folded = <State extends Exclude<PromptState, Queued>>(
  state: State,
  tracker: RunTracker.Tracker
): Folder<State> => ({ state, gathered: state, tracker })

// A stream can go on with another prompt, as one that runs a failed prompt
// again does: nothing of the first is true of it but the workflow.
const ofPrompt = (before: Folder, promptId: PromptId): Folder =>
  before.state === undefined || before.state.promptId === promptId ? before : folder(before.tracker)

const timingOf = (startedAt: number, at: number): Timing => ({ startedAt, elapsedMs: Math.max(0, at - startedAt) })

// What a prompt that runs or has ended is known by, whatever the event was.
const runOf = (before: Folder, { ended, tracker }: RunTracker.Step, promptId: PromptId, at: number) => {
  const { finishedNodes, nodeMs, outputs, previewCount } = before.gathered
  const { cached, nodes, queued, startedAt } = tracker
  const times = Record.map(ended, ({ since }) => Math.max(0, at - since))
  return {
    ...(queued === undefined ? {} : Struct.pick(queued, ["queueNumber", "nodeErrors"])),
    promptId,
    cachedNodes: cached,
    finishedNodes,
    nodeMs: Record.union(nodeMs, times, (earlier, ms) => earlier + ms),
    nodes,
    outputs,
    previewCount,
    ...(startedAt === undefined ? {} : { timing: timingOf(startedAt, at) })
  }
}

// ComfyUI reports a cached node finished too. Without its reports, a node that
// no longer runs has finished.
const finishedBy = (event: RunEvent, { ended, tracker }: RunTracker.Step): ReadonlyArray<string> =>
  RunEvent.guards.ProgressState(event)
    ? Array.difference(Record.keys(Record.filter(event.nodes, ({ state }) => state === "finished")), tracker.cached)
    : Record.keys(ended)

// The node ComfyUI named last counts as running until it reports on it: it does
// so before it names one, unless the report was lost.
const activeNodeOf = ({ current, nodes, running, workflow }: RunTracker.Tracker): ActiveNode | undefined => {
  const named = Array.filter(
    Array.fromNullishOr(current),
    (id) => !Record.has(nodes, id) || Record.has(running, RunTracker.shownAs(nodes, id))
  )
  const [nodeId] = [...Array.map(named, (id) => RunTracker.shownAs(nodes, id)), ...Record.keys(running)]
  if (nodeId === undefined) {
    return undefined
  }
  const node = Option.flatMap(Option.fromNullishOr(workflow), (known) => Record.get(known, nodeId))
  return {
    nodeId,
    ...Option.match(node, {
      onNone: () => ({}),
      onSome: (known) => {
        const title = titleOf(known)
        return { classType: known.class_type, ...(title === undefined ? {} : { title }) }
      }
    }),
    ...Option.match(Record.get(running, nodeId), {
      onNone: () => ({}),
      onSome: ({ since }) => ({ startedAt: since })
    })
  }
}

// A bar stays while its node runs, until ComfyUI names the next one.
const progressAfter = (before: Folder, event: RunEvent, tracker: RunTracker.Tracker): Progress | undefined => {
  if (!RunEvent.guards.Progress(event)) {
    const { progress: shown } = before.gathered
    const isOver = shown?.nodeId !== undefined && Option.isNone(RunTracker.barOf(tracker, shown.nodeId))
    return isOver || RunEvent.guards.Executing(event) ? undefined : shown
  }
  const { max, value } = event
  const nodeId = event.nodeId ?? tracker.current
  if (nodeId === undefined) {
    return { value, max }
  }
  const stepsPerSecond = Option.getOrUndefined(
    Option.map(RunTracker.barOf(tracker, nodeId), (bar) => RunTracker.rateOf(bar))
  )
  return { nodeId, value, max, ...(stepsPerSecond === undefined ? {} : { stepsPerSecond }) }
}

type Weighed = Pick<Running, "cachedNodes" | "finishedNodes" | "nodes">

// The bar of a node of the workflow, when it has one that counts: from
// ComfyUI's states, which tell of each step first, or else from its steps.
const barOf = (tracker: RunTracker.Tracker, id: string): RunTracker.Bar | undefined =>
  Option.orElse(Record.get(tracker.nodes, id), () => RunTracker.barOf(tracker, id)).pipe(
    Option.filter((bar) => bar.max > 0),
    Option.getOrUndefined
  )

// The nodes whose work is done. A node inside a loop never runs by its own id,
// only as the copies the loop makes of it, and ComfyUI does not say how many
// turns there will be: it is done once the node that starts the loop is, which
// runs until the last turn has ended.
const doneNodes = ({ cachedNodes, finishedNodes, nodes }: Weighed): ReadonlySet<string> => {
  const ended = new Set([...cachedNodes, ...finishedNodes])
  const copies = Array.filter(
    Record.values(nodes),
    ({ realNodeId }) => realNodeId !== undefined && ended.has(realNodeId)
  )
  return new Set([...ended, ...Array.map(copies, ({ displayNodeId, nodeId }) => displayNodeId ?? nodeId)])
}

// The work a node has left, in weights: its steps left, or one while it has
// no bar.
const workLeft = (bar: RunTracker.Bar | undefined): number => (bar === undefined ? 1 : Math.max(0, bar.max - bar.value))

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
const weighed = (before: Folder, after: Weighed, tracker: RunTracker.Tracker, workflow: ApiWorkflow): number => {
  const { finishedNodes, overallProgress: share = 0 } = before.gathered
  const { cached: cachedNodes, nodes } = before.tracker
  const doneBefore = doneNodes({ cachedNodes, finishedNodes, nodes })
  const doneAfter = doneNodes(after)
  const open = Array.filter(Record.keys(workflow), (id) => !doneBefore.has(id))
  const stillOpen = Array.filter(open, (id) => !doneAfter.has(id))
  const leftOf = (ids: ReadonlyArray<string>): number =>
    Number.sumAll(Array.map(ids, (id) => workLeft(barOf(before.tracker, id))))
  const steps = Array.map(stillOpen, (id) => {
    const barBefore = barOf(before.tracker, id)
    const bar = barOf(tracker, id)
    const isFirst = bar !== undefined && (barBefore?.max !== bar.max || bar.value < barBefore.value)
    return {
      left: isFirst ? bar.max : workLeft(bar === undefined ? undefined : barBefore),
      leftAfter: workLeft(bar)
    }
  })
  return moved(
    moved(share, leftOf(open), leftOf(stillOpen)),
    Number.sumAll(Array.map(steps, ({ left }) => left)),
    Number.sumAll(Array.map(steps, ({ leftAfter }) => leftAfter))
  )
}

/**
 * Starts a fold, before the first event.
 *
 * @since 0.0.13
 * @category reducers
 */
export const folder = (options?: FoldOptions): Folder => ({
  state: undefined,
  gathered: nothing,
  tracker: RunTracker.make(options?.workflow)
})

/**
 * Folds one `RunEvent`, which arrived at `at` (milliseconds since the epoch,
 * as `Date.now()` gives them), into the snapshot.
 *
 * **Example** (Naming the running node, timing it, and weighing the whole prompt)
 *
 * ```ts import.meta.vitest
 * import { ComfySchema, PromptState } from "effect-comfy"
 *
 * const { cases } = ComfySchema.RunEvent
 * const promptId = ComfySchema.PromptId.make("p1")
 * const workflow = {
 *   "4": { class_type: "CheckpointLoaderSimple", inputs: {} },
 *   "3": { class_type: "KSampler", inputs: {}, _meta: { title: "Sampler" } }
 * }
 *
 * const queued = PromptState.step(PromptState.folder({ workflow }), cases.Queued.make({ promptId, queueNumber: 7 }), 0)
 * queued.state // => { _tag: "Queued", promptId: "p1", queueNumber: 7 }
 *
 * let folded = PromptState.step(queued, cases.Cached.make({ promptId, nodes: ["4"] }), 1000)
 * folded = PromptState.step(folded, cases.Executing.make({ promptId, nodeId: "3" }), 1100)
 * folded = PromptState.step(folded, cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 }), 3000)
 * folded = PromptState.step(folded, cases.Progress.make({ promptId, nodeId: "3", value: 3, max: 4 }), 4000)
 *
 * const running = PromptState.guards.Running(folded.state) ? folded.state : undefined
 * running?.activeNode // => { nodeId: "3", classType: "KSampler", title: "Sampler", startedAt: 1100 }
 * running?.progress // => { nodeId: "3", value: 3, max: 4, stepsPerSecond: 2 }
 * running?.timing // => { startedAt: 1000, elapsedMs: 3000 }
 * // The cached loader is half the nodes; the sampler's 4 steps share the other half.
 * running?.overallProgress // => 0.875
 *
 * const done = PromptState.step(folded, cases.Succeeded.make({ promptId, outputs: {} }), 4600)
 * PromptState.guards.Succeeded(done.state) && done.state.nodeMs // => { "3": 3500 }
 * ```
 *
 * @since 0.0.13
 * @category reducers
 */
export const step = (last: Folder, event: RunEvent, at: number): Folder<PromptState> => {
  const before = ofPrompt(last, event.promptId)
  const change = RunTracker.track(before.tracker, event, at)
  const { tracker } = change
  if (RunEvent.guards.Queued(event)) {
    const state: Queued = { _tag: "Queued", ...Struct.pick(event, ["promptId", "queueNumber", "nodeErrors"]) }
    return { ...before, state, tracker }
  }
  const run = runOf(before, change, event.promptId, at)
  const after = { ...run, finishedNodes: Array.union(run.finishedNodes, finishedBy(event, change)) }
  if (RunEvent.guards.Succeeded(event)) {
    return folded({ _tag: "Succeeded", ...after, outputs: event.outputs }, tracker)
  }
  const activeNode = activeNodeOf(tracker)
  const progress = progressAfter(before, event, tracker)
  const { workflow } = tracker
  const state: Running = {
    _tag: "Running",
    ...after,
    timing: timingOf(tracker.startedAt ?? at, at),
    ...(activeNode === undefined ? {} : { activeNode }),
    ...(progress === undefined ? {} : { progress }),
    ...(workflow === undefined ? {} : { overallProgress: weighed(before, after, tracker, workflow) }),
    ...(RunEvent.guards.Executed(event) ? { outputs: { ...after.outputs, [event.nodeId]: event.output } } : {}),
    previewCount: after.previewCount + (RunEvent.guards.Preview(event) ? 1 : 0)
  }
  return folded(state, tracker)
}

/**
 * Ends the snapshot with the `RunFailed` or `RunInterrupted` a run failed
 * with, which arrived at `at` (milliseconds since the epoch).
 *
 * **Example** (Recording a failed run)
 *
 * ```ts import.meta.vitest
 * import { ComfyError, ComfySchema, PromptState } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const error = new ComfyError.RunFailed({ promptId, nodeId: "3", message: "Out of memory" })
 * const { state } = PromptState.fail(PromptState.folder(), error, Date.now())
 *
 * PromptState.guards.Failed(state) && state.failure // => { nodeId: "3", message: "Out of memory" }
 * ```
 *
 * @since 0.0.2
 * @category reducers
 */
export const fail = (last: Folder, error: RunFailed | RunInterrupted, at: number): Folder<Terminal> => {
  const before = ofPrompt(last, error.promptId)
  const change = RunTracker.stop(before.tracker, at)
  const { overallProgress: share } = before.gathered
  const run = {
    ...runOf(before, change, error.promptId, at),
    ...(share === undefined ? {} : { overallProgress: share })
  }
  return folded(Schema.is(RunFailed)(error) ? failedWith(run, error) : interruptedAt(run, error.nodeId), change.tracker)
}

type Ended = typeof cases.Succeeded.Type

// Field by field: an error's `message` is not one a spread copies.
const failedWith = (run: Omit<Ended, "_tag">, failure: NodeFailure): Terminal => ({
  _tag: "Failed",
  ...run,
  failure: { ...Struct.pick(failure, ["nodeId", "classType", "exceptionType"]), message: failure.message }
})

const interruptedAt = (run: Omit<Ended, "_tag">, nodeId: string | undefined): Terminal => ({
  _tag: "Interrupted",
  ...run,
  ...(nodeId === undefined ? {} : { interruptedNodeId: nodeId })
})

/**
 * Builds the snapshot of a finished prompt from its `HistoryEntry`.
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
 * PromptState.fromHistory(entry).outputs // => { "9": { text: ["ok"] } }
 * ```
 *
 * @since 0.0.2
 * @category constructors
 */
export const fromHistory = (entry: HistoryEntry): Terminal => {
  const { outputs, promptId, queueNumber } = entry
  const run = { ...nothing, promptId, queueNumber, outputs, cachedNodes: [], nodes: {} }
  return HistoryEntry.match(entry, {
    Succeeded: (): Terminal => ({ _tag: "Succeeded", ...run }),
    Failed: (failed) => failedWith(run, failed),
    Interrupted: ({ nodeId }) => interruptedAt(run, nodeId)
  })
}

const isRunEnd = Schema.is(Schema.Union([RunFailed, RunInterrupted]))

/**
 * Folds a `RunEvent` stream into a stream of `PromptState` snapshots: one after
 * each event, and one for the `RunFailed` or `RunInterrupted` it fails with.
 * Other errors (such as `ComfyRequestError` or `PromptNotFound`) remain in the
 * stream's error channel, and nothing comes before the first event. Each event
 * is timed by Effect's `Clock` as it arrives; give the `workflow` the prompt
 * runs to name its nodes and weigh its progress.
 *
 * **Example** (Folding a `RunEvent` stream into snapshots)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { ComfySchema, PromptState } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const events = Stream.make(
 *   ComfySchema.RunEvent.cases.Queued.make({ promptId, queueNumber: 7 }),
 *   ComfySchema.RunEvent.cases.Started.make({ promptId }),
 *   ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: { "9": { text: ["ok"] } } })
 * )
 *
 * const tell = PromptState.match({
 *   Queued: ({ queueNumber }) => `number ${queueNumber}`,
 *   Running: ({ activeNode }) => `runs ${activeNode?.title ?? ""}`,
 *   Succeeded: ({ outputs }) => `made ${Object.keys(outputs).length}`,
 *   Failed: ({ failure }) => failure.message,
 *   Interrupted: () => "stopped"
 * })
 * const told = events.pipe(PromptState.fold(), Stream.map(tell), Stream.runCollect)
 * Effect.runSync(told) // => ["number 7", "runs ", "made 1"]
 * ```
 *
 * @since 0.0.2
 * @category streams
 */
export const fold: {
  (
    options?: FoldOptions
  ): <E, R>(
    events: Stream.Stream<RunEvent, E | RunFailed | RunInterrupted, R>
  ) => Stream.Stream<PromptState, Exclude<E, RunFailed | RunInterrupted>, R>
  <E, R>(
    events: Stream.Stream<RunEvent, E | RunFailed | RunInterrupted, R>,
    options?: FoldOptions
  ): Stream.Stream<PromptState, Exclude<E, RunFailed | RunInterrupted>, R>
} = Function.dual(
  (args) => Stream.isStream(args[0]),
  <E, R>(
    events: Stream.Stream<RunEvent, E | RunFailed | RunInterrupted, R>,
    options?: FoldOptions
  ): Stream.Stream<PromptState, Exclude<E, RunFailed | RunInterrupted>, R> =>
    // The error a run ends with is the last thing told of it.
    Stream.catchIf(
      events,
      (error): error is RunFailed | RunInterrupted => isRunEnd(error),
      (error) => Stream.succeed(error)
    ).pipe(
      Stream.mapAccumEffect(
        () => folder(options),
        (before, told) =>
          Effect.map(Clock.currentTimeMillis, (at) => {
            const after = isRunEnd(told) ? fail(before, told, at) : step(before, told, at)
            return [after, [after.state]] as const
          })
      )
    )
)
