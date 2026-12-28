/**
 * A run as bars against its time, for the terminal: which node ran when, and whether it
 * loaded a model, waited or worked. With what the add-on noted inside ComfyUI that is
 * known of every moment. Without it, only when a node began, had its first step, and ended.
 */
import { Array, type DateTime, Number, Option, Order, Predicate, Record, String } from "effect"
import { RunInside, RunRecord } from "effect-comfy/records"

type Run = RunRecord.RunRecord

type Mark = "loads" | "begins" | "waits" | "works"

const looks: Record.ReadonlyRecord<Mark, readonly [look: string, means: string]> = {
  loads: ["▒", "loading a model"],
  begins: ["▒", "before its first step"],
  waits: ["░", "waiting"],
  works: ["█", "at work"]
}

const markOf: Record.ReadonlyRecord<RunInside.Moment["what"], Mark> = {
  reads: "loads",
  moves: "loads",
  casts: "loads",
  downloads: "waits",
  compiles: "waits",
  program: "waits",
  waits: "waits",
  work: "works"
}

/** What a node was busy with when ComfyUI's add-on was asked last, unless that is its own work. */
export const busyAtLast = (record: Run, node: string): string | undefined => {
  const last = Array.last(RunInside.moments(record))
  return Option.getOrUndefined(
    Option.flatMap(last, (moment) => {
      const mark = markOf[moment.what]
      return moment.node === node && mark !== "works" ? Option.some(looks[mark][1]) : Option.none()
    })
  )
}

/** A node was at it from `at` on, for `ms`, counted from when ComfyUI began. */
interface Stretch {
  readonly node: string
  readonly at: number
  readonly ms: number
  readonly mark: Mark
}

// What is known from outside.
const turnsOf = (record: Run, now: DateTime.DateTime): ReadonlyArray<Stretch> => {
  const { nodes, running = 0, turns } = record
  const open = Array.getSomes(
    Array.map(Record.toEntries(nodes), ([node, { since }]) =>
      Option.map(Option.fromUndefinedOr(since), (start) => ({ node, start, end: RunRecord.lastedMs(record, now) }))
    )
  )
  return Array.flatMap([...turns, ...open], ({ end, node, start }): ReadonlyArray<Stretch> => {
    // Of a node with several turns it isn't known which one had that first step.
    const run = Option.filter(Record.get(nodes, node), (each) => each.turns === 1)
    const first = Option.match(run, {
      onNone: () => 0,
      onSome: ({ firstStepMs = 0, timedMs = 0, timedSteps = 0 }) =>
        Math.max(0, firstStepMs - (timedSteps > 0 ? timedMs / timedSteps : 0))
    })
    const until = Math.min(end, start + first)
    return [
      { node, at: start - running, ms: until - start, mark: "begins" },
      { node, at: until - running, ms: end - until, mark: "works" }
    ]
  })
}

/** How long nodes were at it before their first step, as far as ComfyUI tells. */
export const beforeFirstStep = (record: Run, now: DateTime.DateTime): number =>
  Number.sumAll(Array.map(turnsOf(record, now), ({ mark, ms }) => (mark === "begins" ? ms : 0)))

// With the longest name of ComfyUI's own nodes, it fits a terminal of 80 columns.
const width = 46

const marks = ["loads", "begins", "waits", "works"] as const

const overlap = ({ at, ms }: Stretch, from: number, until: number): number =>
  Math.max(0, Math.min(until, at + ms) - Math.max(from, at))

// Each column shows what most of its time went on, or nothing when the node had less than half of it. A node that
// never had that much of a column is shown where it had the most.
const barOf = (stretches: ReadonlyArray<Stretch>, columnMs: number): string => {
  const columns = Array.makeBy(width, (index) => {
    const from = index * columnMs
    const times = Array.map(marks, (mark) => ({
      look: looks[mark][0],
      ms: Number.sumAll(Array.map(stretches, (each) => (each.mark === mark ? overlap(each, from, from + columnMs) : 0)))
    }))
    return {
      ms: Number.sumAll(Array.map(times, ({ ms }) => ms)),
      look: Array.max(
        times,
        Order.mapInput(Order.Number, ({ ms }: { readonly ms: number }) => ms)
      ).look
    }
  })
  const enough = Math.min(columnMs / 2, Math.max(...Array.map(columns, ({ ms }) => ms)))
  return String.trimEnd(
    Array.join(
      Array.map(columns, ({ look, ms }) => (ms > 0 && ms >= enough ? look : " ")),
      ""
    )
  )
}

const second = 1_000
const minute = 60 * second

// How far apart the times above the bars can be.
const apart = [
  ...Array.map([0.2, 0.5, 1, 2, 5, 10, 20, 30], (each) => each * second),
  ...Array.map([1, 2, 5, 10, 20, 30, 60, 120, 300], (each) => each * minute)
]

// The times that fit above the bars, each beginning at its own column.
const ruler = (ms: number): string => {
  const step = Option.getOrElse(
    Array.findFirst(apart, (each) => ms <= 6 * each),
    () => ms / 5
  )
  const nameOf = (time: number): string =>
    ms < minute
      ? `${Number.round(time / second, 1)} s`
      : `${Math.floor(time / minute)}:${String.padStart(`${Math.floor((time % minute) / second)}`, 2, "0")}`
  return Array.reduce(
    Array.makeBy(Math.floor(ms / step) + 1, (index) => index * step),
    "",
    (line, time) => `${String.padEnd(line, Math.round((time / ms) * width))}${nameOf(time)}`
  )
}

// More would not fit on a screen.
const maxBars = 12

/** The run as rows of a name and its bar, with the times above them and what the bars mean below. */
export const rows = (
  record: Run,
  now: DateTime.DateTime,
  nameOf: (node: string) => string
): ReadonlyArray<readonly [name: string, bar: string]> => {
  const known = RunInside.moments(record)
  const stretches = Array.isReadonlyArrayNonEmpty(known)
    ? Array.map(known, ({ at, ms, node, what }): Stretch => ({ node, at, ms, mark: markOf[what] }))
    : turnsOf(record, now)
  const ms = Math.max(0, ...Array.map(stretches, (each) => each.at + each.ms))
  const nodes = Array.map(Record.toEntries(Array.groupBy(stretches, ({ node }) => node)), ([node, all]) => ({
    node,
    all,
    ms: Number.sumAll(Array.map(all, (each) => each.ms)),
    at: Math.min(...Array.map(all, (each) => (each.ms > 0 ? each.at : ms)))
  }))
  const wide = Array.filter(nodes, (each) => each.ms >= ms / 200)
  const most = Array.take(
    Array.sortWith(wide, (each) => -each.ms, Order.Number),
    maxBars
  )
  const shown = Array.flatMap(most, ({ all }) => Array.filter(all, (each) => each.ms > 0))
  // One bar over all of the run says no more than its time does.
  if (ms < second || (most.length < 2 && Array.dedupe(Array.map(shown, ({ mark }) => mark)).length < 2)) {
    return []
  }
  const isMoving = Option.exists(RunInside.spent(record), ({ parts }) =>
    Array.some(parts, (part) => Predicate.isTagged(part, "Moving"))
  )
  return [
    ["", ruler(ms)],
    ...Array.map(
      Array.sortWith(most, ({ at }) => at, Order.Number),
      ({ all, node }) => [nameOf(node), barOf(all, ms / width)] as const
    ),
    [
      "",
      Array.join(
        Array.flatMap(Record.toEntries(looks), ([mark, [look, means]]) =>
          Array.some(shown, (each) => each.mark === mark)
            ? [`${look} ${mark === "loads" && isMoving ? "loading or moving a model" : means}`]
            : []
        ),
        "   "
      )
    ]
  ]
}
