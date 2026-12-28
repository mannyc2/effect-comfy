/**
 * What differs between two runs: the workflow, the ComfyUI, and where the time
 * went.
 *
 * ComfyUI does not say why it ran a node again whose result it had, so
 * `ranAgain` holds guesses, drawn from what else changed. What the add-on noted
 * inside ComfyUI (`RunInside`) takes the place of some.
 *
 * @since 0.0.7
 */
import { Array, type DateTime, HashSet, Option, Order, Record, Schema } from "effect"
import * as ApiGraph from "../internal/apiGraph.ts"
import * as ApiWorkflow from "../workflow/ApiWorkflow.ts"
import { markPrefix } from "./internal/hiding.ts"
import { compare as compareInside, Gone, PartChange, spent } from "./RunInside.ts"
import {
  isHidden,
  type RecordedNode,
  RunId,
  type RunRecord,
  type Server,
  statusOf,
  stepsPerSecond,
  Times,
  timesOf
} from "./RunRecord.ts"

/**
 * What a node did in one of the runs: it `ran`, its result came from the
 * cache, or the run ended before it (`none`).
 *
 * @since 0.0.7
 * @category models
 */
export const Side = Schema.Struct({
  node: Schema.String,
  did: Schema.Literals(["ran", "cached", "none"]),
  ms: Schema.Finite,
  firstStepMs: Schema.optional(Schema.Finite),
  stepsPerSecond: Schema.optional(Schema.Finite)
})

/**
 * @since 0.0.7
 * @category models
 */
export type Side = typeof Side.Type

/**
 * A node that ran in at least one of the runs. `before` or `after` is absent
 * when that run's workflow does not have the node. `difference` is how much
 * longer it took in the later run, in milliseconds.
 *
 * @since 0.0.7
 * @category models
 */
export const NodeTime = Schema.Struct({
  classType: Schema.String,
  before: Schema.optional(Side),
  after: Schema.optional(Side),
  difference: Schema.Finite
})

/**
 * @since 0.0.7
 * @category models
 */
export type NodeTime = typeof NodeTime.Type

/**
 * Why a node most likely ran again.
 *
 * - `changed`: an input of its own changed.
 * - `upstream`: a node that it reads from, directly or through others, changed.
 * - `otherServer`: the runs went to two ComfyUIs, and each has its own cache.
 * - `restarted`: ComfyUI was restarted in between, which empties its cache.
 * - `dropped`: ComfyUI had this very result and dropped it. That is no guess, as
 *   the add-on in ComfyUI noted it.
 * - `always`: the node runs every time, or one that it reads from does. The
 *   add-on noted that too.
 * - `unknown`: nothing in the records explains it. The node may be one that
 *   always runs, a file it reads may have changed, or ComfyUI dropped its
 *   result, for want of memory or for another prompt in between.
 *
 * @since 0.0.7
 * @category models
 */
export const Guess = Schema.Literals([
  "changed",
  "upstream",
  "otherServer",
  "restarted",
  "dropped",
  "always",
  "unknown"
])

/**
 * @since 0.0.7
 * @category models
 */
export type Guess = typeof Guess.Type

/**
 * A node that ran in the later run although the earlier one had its result.
 * `from` names the changed nodes that it reads from, for `upstream`, and those
 * that run every time, for `always`, unless that is the node itself. `gone` says
 * why ComfyUI `dropped` it.
 *
 * @since 0.0.7
 * @category models
 */
export const RanAgain = Schema.Struct({
  node: Schema.String,
  classType: Schema.String,
  guess: Guess,
  from: Schema.optional(Schema.Array(Schema.String)),
  gone: Schema.optional(Gone)
})

/**
 * @since 0.0.7
 * @category models
 */
export type RanAgain = typeof RanAgain.Type

/**
 * Something the two runs' ComfyUIs differ in, such as its version. A side is
 * absent when that run's record does not say.
 *
 * @since 0.0.7
 * @category models
 */
export const ServerChange = Schema.Struct({
  what: Schema.Literals(["url", "backend", "comfyui", "pytorch", "python", "os", "devices"]),
  before: Schema.optional(Schema.String),
  after: Schema.optional(Schema.String)
})

/**
 * @since 0.0.7
 * @category models
 */
export type ServerChange = typeof ServerChange.Type

/**
 * What differs between two runs.
 *
 * - `times`: where the time of each went.
 * - `server`: what differs in the ComfyUI they ran on.
 * - `workflow`: what changed in the workflow. Absent when one of the records
 *   does not have it.
 * - `notCompared`: the inputs whose hidden texts cannot be compared, by the
 *   later run's node ids, since the records come from folders with different
 *   keys. Any of them may have changed.
 * - `nodes`: the nodes that ran, those whose time differs the most first.
 * - `ranAgain`: the nodes that ran again, in the order of the workflow. None
 *   when `before` is not the earlier run.
 * - `inside`: what the time of both went on inside ComfyUI, when the add-on noted
 *   both.
 *
 * @since 0.0.7
 * @category models
 */
export const RunDiff = Schema.Struct({
  before: RunId,
  after: RunId,
  times: Schema.Struct({ before: Times, after: Times }),
  server: Schema.Array(ServerChange),
  workflow: Schema.optional(ApiWorkflow.Diff),
  notCompared: Schema.Array(Schema.Struct({ node: Schema.String, classType: Schema.String, input: Schema.String })),
  nodes: Schema.Array(NodeTime),
  ranAgain: Schema.Array(RanAgain),
  inside: Schema.optional(Schema.Array(PartChange))
})

/**
 * @since 0.0.7
 * @category models
 */
export type RunDiff = typeof RunDiff.Type

type Workflow = Record.ReadonlyRecord<string, RecordedNode>

// The workflow with one mark for every hidden text, so that marks of two keys
// do not show as changes.
const withoutMarks = (workflow: Workflow): Workflow =>
  Record.map(workflow, ({ class_type, inputs }) => ({
    class_type: isHidden(class_type) ? markPrefix : class_type,
    inputs: Record.map(inputs, (value) => (isHidden(value) ? markPrefix : value))
  }))

const get = <A>(of: Record.ReadonlyRecord<string, A>, id: string): A | undefined =>
  Option.getOrUndefined(Record.get(of, id))

const sideOf = (record: RunRecord, id: string): Side => {
  const run = get(record.nodes, id)
  return run === undefined
    ? { node: id, did: Array.contains(record.cached, id) ? "cached" : "none", ms: 0 }
    : { node: id, did: "ran", ms: run.ms, firstStepMs: run.firstStepMs, stepsPerSecond: stepsPerSecond(run) }
}

// The nodes whose results the run had: those that were cached, and those that
// ran to their end. A run that did not succeed ended with the nodes that ran then.
const resultsOf = (record: RunRecord, now: DateTime.DateTime): HashSet.HashSet<string> => {
  const isWhole = statusOf(record, now) === "succeeded"
  const cut = Array.map(
    Array.filter(record.turns, ({ end }) => !isWhole && end === record.ended),
    ({ node }) => node
  )
  const ran = Record.keys(
    Record.filter(record.nodes, ({ since }, id) => since === undefined && !Array.contains(cut, id))
  )
  return HashSet.fromIterable([...record.cached, ...ran])
}

const devicesOf = ({ devices }: Server): string | undefined =>
  devices === undefined
    ? undefined
    : Array.join(
        Array.map(devices, ({ name }) => name),
        ", "
      )

const serverChanges = (before: Server = {}, after: Server = {}): ReadonlyArray<ServerChange> =>
  Array.filter(
    [
      { what: "url", before: before.url, after: after.url },
      { what: "backend", before: before.backend, after: after.backend },
      { what: "comfyui", before: before.comfyui, after: after.comfyui },
      { what: "pytorch", before: before.pytorch, after: after.pytorch },
      { what: "python", before: before.python, after: after.python },
      { what: "os", before: before.os, after: after.os },
      { what: "devices", before: devicesOf(before), after: devicesOf(after) }
    ] as const,
    (change) => change.before !== change.after
  )

interface Compared {
  readonly before: RunRecord
  readonly after: RunRecord
  readonly server: ReadonlyArray<ServerChange>
  readonly workflow: ApiWorkflow.Diff
  readonly now: DateTime.DateTime
}

const classIn = (workflow: Workflow | undefined, id: string): string => get(workflow ?? {}, id)?.class_type ?? ""

const nodeTimes = ({ after, before, workflow }: Compared): ReadonlyArray<NodeTime> => {
  const timeOf = (was: string | undefined, is: string | undefined): NodeTime => {
    const earlier = was === undefined ? undefined : sideOf(before, was)
    const later = is === undefined ? undefined : sideOf(after, is)
    return {
      classType: is === undefined ? classIn(before.workflow, was ?? "") : classIn(after.workflow, is),
      before: earlier,
      after: later,
      difference: (later?.ms ?? 0) - (earlier?.ms ?? 0)
    }
  }
  const all = [
    ...Array.map(workflow.paired, (pair) => timeOf(pair.before, pair.after)),
    ...Array.map(workflow.removed, (id) => timeOf(id, undefined)),
    ...Array.map(workflow.added, (id) => timeOf(undefined, id))
  ]
  return Array.sortWith(
    Array.filter(all, (time) => time.before?.did === "ran" || time.after?.did === "ran"),
    ({ difference }) => -Math.abs(difference),
    Order.Number
  )
}

const isEarlier = Order.isLessThan(Order.String)

const ranAgain = ({ after, before, now, server, workflow }: Compared): ReadonlyArray<RanAgain> => {
  // An id begins with when its run started.
  if (!isEarlier(before.id, after.id)) {
    return []
  }
  const nodes = after.workflow ?? {}
  const { graph } = ApiGraph.fromNodes(nodes)
  const had = resultsOf(before, now)
  const changed = [...Array.map(workflow.changed, (change) => change.after), ...workflow.added]
  const isElsewhere = Array.some(server, ({ what }) => what === "url" || what === "backend")
  const boots = [before.server?.bootId, after.server?.bootId]
  const isRestarted = Array.every(boots, (boot) => boot !== undefined) && boots[0] !== boots[1]
  const notes = after.inside?.nodes ?? {}
  const always = Record.keys(Record.filter(notes, ({ check }) => check !== undefined))
  return Array.map(
    Array.filter(workflow.paired, (pair) => HashSet.has(had, pair.before) && Record.has(after.nodes, pair.after)),
    ({ after: node }): RanAgain => {
      const again = { node, classType: classIn(nodes, node) }
      if (Array.contains(changed, node)) {
        return { ...again, guess: "changed" }
      }
      // The node itself, and all that it reads from.
      const above = ApiGraph.upstream(graph, [node])
      const from = Array.intersection(changed, above)
      if (Array.isReadonlyArrayNonEmpty(from)) {
        return { ...again, guess: "upstream", from }
      }
      const gone = get(notes, node)?.had
      if (gone !== undefined) {
        return { ...again, guess: "dropped", gone }
      }
      if (Array.isReadonlyArrayNonEmpty(Array.intersection(always, above))) {
        const others = Array.filter(always, (id) => id !== node && Array.contains(above, id))
        return { ...again, guess: "always", ...(Array.isReadonlyArrayNonEmpty(others) ? { from: others } : {}) }
      }
      return { ...again, guess: isElsewhere ? "otherServer" : isRestarted ? "restarted" : "unknown" }
    }
  )
}

/**
 * Compares two runs, `before` being the earlier one.
 *
 * Nodes are paired as `ApiWorkflow.diff` pairs them, by what they are and not
 * by id, so a workflow that was renumbered is the same.
 *
 * **Example** (Why the second of two runs was faster)
 *
 * ```ts import.meta.vitest
 * import { DateTime } from "effect"
 * import { RunDiff, RunRecord } from "effect-comfy/records"
 *
 * const sampler = (steps: number) => ({ "3": { class_type: "KSampler", inputs: { steps } } })
 * const run = (id: string, steps: number, ms: number): RunRecord.RunRecord => ({
 *   version: 1,
 *   id: RunRecord.RunId.make(id),
 *   startedAt: DateTime.makeUnsafe(0),
 *   writtenAt: DateTime.makeUnsafe(0),
 *   key: "3f2a9c01",
 *   workflow: sampler(steps),
 *   queued: 0,
 *   running: 0,
 *   ended: ms,
 *   outcome: { _tag: "Succeeded", files: 1 },
 *   cached: [],
 *   nodes: { "3": { ms, turns: 1 } },
 *   turns: [{ node: "3", start: 0, end: ms }]
 * })
 * const before = run("20260314-150926535-5f0c1a", 30, 9000)
 * const after = run("20260314-151202118-77aa01", 20, 6000)
 * const diff = RunDiff.compare(before, after, DateTime.makeUnsafe(0))
 *
 * diff.workflow?.changed // => [{ before: "3", after: "3", classType: "KSampler", inputs: [{ input: "steps", before: 30, after: 20 }] }]
 * diff.nodes[0]?.difference // => -3000
 * diff.ranAgain // => [{ node: "3", classType: "KSampler", guess: "changed" }]
 * ```
 *
 * @since 0.0.7
 * @category comparing
 */
export const compare = (before: RunRecord, after: RunRecord, now: DateTime.DateTime): RunDiff => {
  const sameKey = before.key === after.key
  const shown = (workflow: Workflow): Workflow => (sameKey ? workflow : withoutMarks(workflow))
  const server = serverChanges(before.server, after.server)
  const workflow =
    before.workflow === undefined || after.workflow === undefined
      ? undefined
      : ApiWorkflow.diff(shown(before.workflow), shown(after.workflow))
  const compared = workflow === undefined ? undefined : { before, after, server, workflow, now }
  const notCompared =
    sameKey || workflow === undefined
      ? []
      : Array.flatMap(workflow.paired, (pair) => {
          const was = get(before.workflow ?? {}, pair.before)?.inputs ?? {}
          const { class_type: classType = "", inputs = {} } = get(after.workflow ?? {}, pair.after) ?? {}
          return Array.map(
            Record.keys(Record.filter(inputs, (value, input) => isHidden(value) && isHidden(get(was, input)))),
            (input) => ({ node: pair.after, classType, input })
          )
        })
  return {
    before: before.id,
    after: after.id,
    times: { before: timesOf(before, now), after: timesOf(after, now) },
    server,
    workflow,
    notCompared,
    nodes: compared === undefined ? [] : nodeTimes(compared),
    ranAgain: compared === undefined ? [] : ranAgain(compared),
    inside: Option.getOrUndefined(Option.zipWith(spent(before), spent(after), (was, is) => compareInside(was, is)))
  }
}
