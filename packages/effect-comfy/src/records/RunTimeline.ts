/**
 * A run as a timeline, in the JSON format of Chrome's trace viewer, which
 * [Perfetto](https://ui.perfetto.dev) opens.
 *
 * One track shows the run: the time before the queue, in it, and running.
 * Below it, each node has a slice for each turn it ran. Nodes that ran at the
 * same time are on tracks of their own. A slice that a run had not finished
 * when its record ended says so in its name.
 *
 * With what the add-on noted inside ComfyUI (`RunInside`), more tracks show what its
 * worker was busy with, each step, and which models were in place, from when to when. A run that
 * was looked at closely (`RunProfile`) has a track with each operation of the GPU in those steps.
 *
 * @since 0.0.7
 */
import { Array, DateTime, Option, Order, Predicate, Record, Schema } from "effect"
import * as InsideTracks from "./internal/insideTracks.ts"
import { lastedMs, type RunRecord, statusOf, stepsPerSecond, type Turn } from "./RunRecord.ts"

/**
 * An event of a trace: a slice (`X`), a moment (`i`), or the name of a
 * process or a track (`M`). `ts` and `dur` are in microseconds.
 *
 * @since 0.0.7
 * @category models
 */
export const TraceEvent = Schema.Struct({
  name: Schema.String,
  ph: Schema.Literals(["X", "i", "M"]),
  pid: Schema.Int,
  tid: Schema.Int,
  ts: Schema.optional(Schema.Finite),
  dur: Schema.optional(Schema.Finite),
  s: Schema.optional(Schema.Literals(["p"])),
  args: Schema.optional(Schema.Record(Schema.String, Schema.Json))
})

/**
 * @since 0.0.7
 * @category models
 */
export type TraceEvent = typeof TraceEvent.Type

/**
 * A trace, as its file holds it.
 *
 * @since 0.0.7
 * @category models
 */
export const Trace = Schema.Struct({
  displayTimeUnit: Schema.Literal("ms"),
  otherData: Schema.Record(Schema.String, Schema.Json),
  traceEvents: Schema.Array(TraceEvent)
})

/**
 * @since 0.0.7
 * @category models
 */
export type Trace = typeof Trace.Type

const pid = 1
const runTrack = 1

interface Slice extends Turn {
  readonly isFinished: boolean
}

// Puts each slice on the first track that is free when it starts: two slices
// of one track may not overlap.
const onTracks = <S extends { readonly start: number; readonly end: number }>(
  slices: ReadonlyArray<S>
): ReadonlyArray<readonly [track: number, slice: S]> => {
  const freeFrom: Array<number> = []
  return Array.map(
    Array.sortWith(slices, ({ start }) => start, Order.Number),
    (slice) => {
      const track = Option.getOrElse(
        Array.findFirstIndex(freeFrom, (free) => free <= slice.start),
        () => freeFrom.length
      )
      freeFrom[track] = slice.end
      return [track, slice] as const
    }
  )
}

const slice = (
  name: string,
  tid: number,
  [start, end]: readonly [start: number, end: number],
  args?: Record.ReadonlyRecord<string, Schema.Json>
): TraceEvent => ({ name, ph: "X", pid, tid, ts: start * 1000, dur: (end - start) * 1000, args })

// Something at one moment.
const moment = (name: string, at: number, args?: Record.ReadonlyRecord<string, Schema.Json>): TraceEvent => ({
  name,
  ph: "i",
  pid,
  tid: runTrack,
  ts: at * 1000,
  s: "p",
  args
})

const named = (name: "process_name" | "thread_name", tid: number, value: string): TraceEvent => ({
  name,
  ph: "M",
  pid,
  tid,
  args: { name: value }
})

// A record has the steps of all a node's turns together, so a slice of one with
// several shows only how fast they were.
const stepsOf = (nodes: RunRecord["nodes"], id: string) =>
  Option.match(Record.get(nodes, id), {
    onNone: () => ({}),
    onSome: (run) =>
      Record.filter({ steps: run.turns === 1 ? run.steps : undefined, stepsPerSecond: stepsPerSecond(run) }, (value) =>
        Predicate.isNotUndefined(value)
      )
  })

// The tracks of what went on inside ComfyUI, from `firstTrack` on.
const insideEvents = (record: RunRecord, firstTrack: number): ReadonlyArray<TraceEvent> => {
  if (record.inside === undefined) {
    return []
  }
  const { busy, gpu, models, out, steps } = InsideTracks.tracksOf(record, record.inside)
  const lanes = Array.flatMap(
    [
      ["inside ComfyUI", busy],
      ["steps", steps],
      ["GPU, looked at closely", gpu],
      ["models in place", models]
    ] as const,
    ([name, slices]) =>
      Array.map(Record.values(Array.groupBy(onTracks(slices), ([track]) => `${track}`)), (on, index) => ({
        name: index === 0 ? name : `${name} ${index + 1}`,
        on
      }))
  )
  return [
    ...Array.flatMap(lanes, ({ name, on }, index) => [
      named("thread_name", firstTrack + index, name),
      ...Array.map(on, ([, { args, end, name: what, start }]) => slice(what, firstTrack + index, [start, end], args))
    ]),
    ...Array.map(out, ({ args, name, start }) => moment(name, start, args))
  ]
}

const inputsOf = (workflow: NonNullable<RunRecord["workflow"]>, id: string) =>
  Option.match(Record.get(workflow, id), { onNone: () => ({}), onSome: ({ inputs }) => ({ inputs }) })

/**
 * The timeline of a run, as far as it had got at `now`.
 *
 * **Example** (The slices of a run)
 *
 * ```ts import.meta.vitest
 * import { Array, DateTime } from "effect"
 * import { RunRecord, RunTimeline } from "effect-comfy/records"
 *
 * const { traceEvents } = RunTimeline.trace(
 *   {
 *     version: 1,
 *     id: RunRecord.RunId.make("20260314-150926535-5f0c1a"),
 *     startedAt: DateTime.makeUnsafe(0),
 *     writtenAt: DateTime.makeUnsafe(0),
 *     key: "3f2a9c01",
 *     workflow: { "3": { class_type: "KSampler", inputs: { steps: 20 } } },
 *     queued: 2,
 *     running: 5,
 *     ended: 90,
 *     outcome: { _tag: "Succeeded", files: 1 },
 *     cached: [],
 *     nodes: { "3": { ms: 80, turns: 1 } },
 *     turns: [{ node: "3", start: 8, end: 88 }]
 *   },
 *   DateTime.makeUnsafe(0)
 * )
 *
 * Array.map(Array.filter(traceEvents, ({ ph }) => ph === "X"), ({ dur, name, ts }) => [name, ts, dur]) // => [["before the queue", 0, 2000], ["in the queue", 2000, 3000], ["running", 5000, 85000], ["KSampler (3)", 8000, 80000]]
 * ```
 *
 * @since 0.0.7
 * @category converting
 */
export const trace = (record: RunRecord, now: DateTime.DateTime): Trace => {
  const { cached, nodes, queued, running, workflow = {} } = record
  const until = lastedMs(record, now)
  const status = statusOf(record, now)
  const isCut = status !== "succeeded"
  const turns = onTracks([
    // A run that did not succeed ended with the nodes that ran then.
    ...Array.map(record.turns, (turn): Slice => ({ ...turn, isFinished: !(isCut && turn.end === record.ended) })),
    ...Array.getSomes(
      Array.map(Record.toEntries(nodes), ([node, { since }]) =>
        Option.map(Option.fromUndefinedOr(since), (start): Slice => ({ node, start, end: until, isFinished: false }))
      )
    )
  ])
  const tracks = Array.dedupe(Array.map(turns, ([track]) => track))
  const classOf = (id: string) =>
    Option.match(Record.get(workflow, id), { onNone: () => id, onSome: (node) => `${node.class_type} (${id})` })
  const phases = [
    ["before the queue", 0, queued ?? running ?? until],
    ["in the queue", queued, running ?? until],
    ["running", running, until]
  ] as const
  return {
    displayTimeUnit: "ms",
    otherData: { run: record.id, startedAt: DateTime.formatIso(record.startedAt), status },
    traceEvents: [
      named("process_name", 0, `ComfyUI run ${record.id}`),
      named("thread_name", runTrack, "run"),
      ...Array.map(tracks, (track) =>
        named("thread_name", runTrack + 1 + track, track === 0 ? "nodes" : `nodes at the same time ${track + 1}`)
      ),
      ...Array.getSomes(
        Array.map(phases, ([name, start, end]) =>
          Option.map(Option.fromUndefinedOr(start), (from) => slice(name, runTrack, [from, end]))
        )
      ),
      ...Array.map(turns, ([track, { end, isFinished, node, start }]) => {
        const args = { node, ...stepsOf(nodes, node), ...inputsOf(workflow, node) }
        return slice(`${classOf(node)}${isFinished ? "" : ", not finished"}`, runTrack + 1 + track, [start, end], args)
      }),
      ...(Array.isReadonlyArrayNonEmpty(cached) && running !== undefined
        ? [moment(`${cached.length} from the cache`, running, { nodes: Array.map(cached, (id) => classOf(id)) })]
        : []),
      ...insideEvents(record, runTrack + 1 + tracks.length),
      moment(status, until)
    ]
  }
}
