/**
 * Follows a run from its events: which nodes run, since when, and the steps
 * they report. `PromptState` makes its snapshots of it, `ComfyTrace` its spans
 * and the run records their turns. ComfyUI runs nodes that wait on something
 * else, as API nodes do, at the same time, so one that starts does not mean
 * that the one before has ended.
 *
 * Every time is in milliseconds, on a clock of the caller's.
 */
import { Array, Option, Record } from "effect"
import { type NodeProgress, RunEvent } from "../ComfySchema.ts"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"

type ById<A> = Record.ReadonlyRecord<string, A>

export interface Bar {
  readonly value: number
  readonly max: number
}

/**
 * Steps counted up to `value`. They are timed `from` the first reading, since a
 * sampler loads its model before it, and from the second once there is a third:
 * ComfyUI tells of a step when it has given it to the GPU, which is then up to a
 * step behind, but not after a first one that waited for the model's weights. So
 * the second comes too soon after that one. A reading counts when it is of more
 * steps than the one before, and came a millisecond later or more.
 */
export interface Steps {
  readonly value: number
  readonly readings: number
  readonly firstAt: number
  readonly from: { readonly value: number; readonly at: number }
  readonly lastAt: number
}

/** A node's turn, from when it was first seen running to when it no longer is. */
export interface Turn {
  readonly since: number
  /**
   * The bars it showed, by ComfyUI's own ids: a loop's copies of a node, and
   * the nodes it expanded into, may each show one.
   */
  readonly bars: ById<Bar & Steps>
  /** The bar read last. */
  readonly bar: Bar | undefined
  /** The steps done over all its bars, those that others have replaced too. */
  readonly steps: Steps | undefined
}

export interface Tracker {
  readonly queued: typeof RunEvent.cases.Queued.Type | undefined
  readonly workflow: ApiWorkflow | undefined
  /** When the prompt was first seen running, which one that is only seen to succeed never was. */
  readonly startedAt: number | undefined
  readonly cached: ReadonlyArray<string>
  /** The last state ComfyUI reported of each node, by its own ids. */
  readonly nodes: ById<NodeProgress>
  /** The node ComfyUI named last, which a bar without one is about. */
  readonly current: string | undefined
  /** The nodes that run now, by their ids in the workflow. */
  readonly running: ById<Turn>
}

/** What an event changed: the nodes that began, and the turns that ended. */
export interface Step {
  readonly tracker: Tracker
  readonly began: ReadonlyArray<string>
  readonly ended: ById<Turn>
}

export const make = (workflow: ApiWorkflow | undefined): Tracker => ({
  queued: undefined,
  workflow,
  startedAt: undefined,
  cached: [],
  nodes: {},
  current: undefined,
  running: {}
})

/**
 * The id in the workflow of a node ComfyUI names. A loop's copy of a node, and
 * a node another expanded into, have ids of their own, and ComfyUI says which
 * node of the workflow shows them. (Its `real_node_id` is not that one: for a
 * loop's copies it is the node that starts the loop.)
 */
export const shownAs = (nodes: ById<NodeProgress>, id: string): string =>
  Option.match(Record.get(nodes, id), { onNone: () => id, onSome: ({ displayNodeId }) => displayNodeId ?? id })

/** The bar of a node that runs, by ComfyUI's id for it. */
export const barOf = ({ nodes, running }: Tracker, id: string): Option.Option<Bar & Steps> =>
  Option.flatMap(Record.get(running, shownAs(nodes, id)), ({ bars }) => Record.get(bars, id))

/** Steps per second, once two readings at different times tell it. */
export const rateOf = ({ from, lastAt, value }: Steps): number | undefined =>
  value > from.value && lastAt > from.at ? (1_000 * (value - from.value)) / (lastAt - from.at) : undefined

const counted = (before: Steps | undefined, value: number, at: number): Steps => {
  if (before === undefined) {
    return { value, readings: 1, firstAt: at, from: { value, at }, lastAt: at }
  }
  // Steps told at once are read some microseconds apart. Those of the first word were all done by then.
  if (value === before.value || Math.abs(at - before.lastAt) < 1) {
    return { ...before, value, from: before.readings === 1 ? { value, at: before.firstAt } : before.from }
  }
  return {
    ...before,
    value,
    readings: before.readings + 1,
    from: before.readings === 2 ? { value: before.value, at: before.lastAt } : before.from,
    lastAt: at
  }
}

// A bar of another length, or one that went back, is the node's next bar.
const read = (turn: Turn, id: string, { max, value }: Bar, at: number): Turn => {
  const known = Option.getOrUndefined(
    Option.filter(Record.get(turn.bars, id), (bar) => max === bar.max && value >= bar.value)
  )
  return {
    ...turn,
    bars: Record.set(turn.bars, id, { ...counted(known, value, at), max }),
    bar: { value, max },
    steps: counted(turn.steps, (turn.steps?.value ?? 0) + value - (known?.value ?? 0), at)
  }
}

// A `ProgressState` lists every node that has started, so one it leaves out has
// gone back to waiting for an input. Until the first one, all that is known is
// the node ComfyUI named last.
const runningAfter = (event: RunEvent, { current, nodes, running }: Tracker): ReadonlyArray<string> => {
  if (RunEvent.guards.Succeeded(event)) {
    return []
  }
  if (RunEvent.guards.ProgressState(event)) {
    const reported = Record.filter(event.nodes, ({ state }) => state === "running")
    return Array.dedupe(Array.map(Record.keys(reported), (id) => shownAs(nodes, id)))
  }
  return Record.isEmptyReadonlyRecord(nodes) ? Array.fromNullishOr(current) : Record.keys(running)
}

const move = (before: Tracker, ids: ReadonlyArray<string>, at: number): Step => {
  const began = Array.filter(ids, (id) => !Record.has(before.running, id))
  const turn: Turn = { since: at, bars: {}, bar: undefined, steps: undefined }
  const running = {
    ...Record.filter(before.running, (_, id) => Array.contains(ids, id)),
    ...Record.fromEntries(Array.map(began, (id) => [id, turn]))
  }
  return {
    tracker: { ...before, running },
    began,
    ended: Record.filter(before.running, (_, id) => !Array.contains(ids, id))
  }
}

/** Ends the turn of every node that runs, as the end of the run does. */
export const stop = (before: Tracker, at: number): Step => move(before, [], at)

/** What an event that arrived at `at` changes. */
export const track = (before: Tracker, event: RunEvent, at: number): Step => {
  if (RunEvent.guards.Queued(event)) {
    const workflow = event.workflow ?? before.workflow
    return { tracker: { ...before, queued: event, workflow }, began: [], ended: {} }
  }
  const isBar = RunEvent.guards.Progress(event)
  const nodes = RunEvent.guards.ProgressState(event) ? { ...before.nodes, ...event.nodes } : before.nodes
  const known: Tracker = {
    ...before,
    startedAt: before.startedAt ?? (RunEvent.guards.Succeeded(event) ? undefined : at),
    cached: RunEvent.guards.Cached(event) ? Array.union(before.cached, event.nodes) : before.cached,
    nodes,
    current: RunEvent.guards.Executing(event)
      ? event.nodeId
      : (before.current ?? (isBar ? (event.nodeId ?? undefined) : undefined)),
    // A watch that began while a loop ran may know a copy by its own id only,
    // until ComfyUI reports which node shows it.
    running: Record.mapKeys(before.running, (id) => shownAs(nodes, id))
  }
  const moved = move(known, runningAfter(event, known), at)
  const source = isBar ? (event.nodeId ?? known.current) : undefined
  if (!isBar || source === undefined) {
    return moved
  }
  const { running } = moved.tracker
  const withBar = Record.modify(running, shownAs(nodes, source), (turn) => read(turn, source, event, at))
  return { ...moved, tracker: { ...moved.tracker, running: Option.getOrElse(withBar, () => running) } }
}
