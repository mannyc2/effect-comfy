/** A run that a page shows: one that goes on, as it is heard of, or one that is over, to play once more. */
import { Array, Equal, Option, Schema } from "effect"
import { Changes } from "../engine/changes.ts"
import { By, Heard, type RunBroke } from "./Heard.ts"
import {
  endedAt,
  endOf,
  isOver,
  Moment,
  rateOf,
  Recording,
  start,
  startedAt,
  steppedAt,
  withKept,
  withNext
} from "./Recording.ts"

export const Broke = Schema.Struct({
  node: Schema.NullOr(Schema.String),
  type: Schema.String,
  message: Schema.String,
  isLost: Schema.Boolean
})
export type Broke = typeof Broke.Type

export const Run = Schema.Struct({
  /** Each run has its own. */
  id: Schema.Int,
  mode: Schema.Literals(["live", "replay", "still"]),
  /** What it makes is there, so its clock can go anywhere in it and nothing has to run for that. */
  isMade: Schema.Boolean,
  /** A ComfyUI does it, and says when. Until then, its recording is what was expected. */
  isReal: Schema.Boolean,
  /** Whose picture it gives, once it has begun. */
  by: By,
  recording: Recording,
  moment: Moment,
  /** The node that works, once one does. */
  node: Schema.NullOr(Schema.String),
  /** The last preview that came. */
  preview: Schema.NullOr(Schema.String),
  broke: Schema.NullOr(Broke)
})
export type Run = typeof Run.Type

export const begin = (id: number, recording: Recording, isReal: boolean): Run => ({
  id,
  mode: "live",
  isMade: false,
  isReal,
  by: "recipe",
  recording,
  moment: start,
  node: null,
  preview: null,
  broke: null
})

/** How many times as fast as it goes a page shows it. What goes on somewhere else has its own pace. */
export const paceOf = ({ isReal, mode, recording }: Run): number => (isReal && mode === "live" ? 1 : rateOf(recording))

/** The place of a node that is over by now. */
const placeBefore = ({ moment, recording }: Run, node: string): Option.Option<number> =>
  Array.findFirstIndex(Array.take(recording.spans, moment.over), (span) => span.node === node)

const working = (run: Run, node: string, at: number | undefined): Run => {
  // A run that the page plays from a later moment tells of the start as well, which is over for whoever watches.
  if (run.node === node || (at === undefined && Option.isSome(placeBefore(run, node)))) {
    return run
  }
  const over = run.moment.over + (run.node === null ? 0 : 1)
  const recording = at === undefined ? withNext(run.recording, over, node) : startedAt(run.recording, over, node, at)
  const isSame =
    run.node === null && Array.get(run.recording.spans, over).pipe(Option.exists((span) => span.node === node))
  return { ...run, node, recording, moment: { over, step: isSame ? run.moment.step : 0 } }
}

const stepping = (run: Run, node: string, value: number, max: number, at: number | undefined): Run => {
  const next = working(run, node, at)
  const step = Math.min(value, max - 1)
  return next.node !== node
    ? next
    : at === undefined
      ? { ...next, moment: { ...next.moment, step: Math.max(step, next.moment.step) } }
      : {
          ...next,
          recording: steppedAt(next.recording, next.moment.over, value, max, at),
          moment: { ...next.moment, step }
        }
}

const ended = (run: Run, at: number | undefined): Run => {
  const recording = at === undefined ? run.recording : endedAt(run.recording, run.moment.over, at)
  return { ...run, mode: "still", isMade: true, recording, moment: endOf(recording), node: null }
}

/** The run after one more event of it. */
export const heard = (run: Run, event: Heard): Run =>
  Heard.match(event, {
    Queued: ({ by }): Run => ({ ...run, by }),
    Cached: ({ nodes }): Run => ({ ...run, recording: withKept(run.recording, nodes) }),
    Executing: ({ at, nodeId }): Run => working(run, nodeId, at),
    // Some nodes say how far they are and never that they started.
    Progress: ({ at, max, nodeId, value }): Run => stepping(run, nodeId, value, max, at),
    Preview: ({ href }): Run => ({ ...run, preview: href }),
    Executed: (): Run => run,
    Succeeded: ({ at }): Run => ended(run, at)
  })

/** It stops at the node that raised, also if its clock was moved past that. One that ComfyUI refuses to start has no node at work yet. */
export const broken = (run: Run, { isLost = false, message, nodeId, type }: RunBroke): Run => {
  const at =
    nodeId === undefined
      ? run
      : Option.match(placeBefore(run, nodeId), {
          onNone: () => working(run, nodeId, undefined),
          onSome: (over) => ({ ...run, node: nodeId, moment: { over, step: 0 } })
        })
  return { ...at, mode: "still", broke: { node: nodeId ?? null, type, message, isLost } }
}

export const isAtEnd = ({ moment, recording }: Run): boolean => isOver(recording, moment)

/** With its clock somewhere else. */
export const movedTo = (run: Run, moment: Moment): Run => ({ ...run, moment, node: null, preview: null })

/** What stopped it, while its clock is at the node that raised. */
export const brokeAt = ({ broke, moment, recording }: Run): Broke | null =>
  broke === null ||
  broke.node === null ||
  Option.exists(Array.get(recording.spans, moment.over), ({ node }) => node === broke.node)
    ? broke
    : null

/** The clock stands where it is. */
export const paused = (run: Run): Run => ({ ...run, mode: "still" })

/** It goes on from where its clock is: what is made is gone through again, and what isn't has to run. */
export const resumed = (run: Run): Run => ({
  ...run,
  mode: run.isMade ? "replay" : "live",
  node: null,
  preview: null,
  moment: run.isMade && isAtEnd(run) ? start : run.moment
})

/** A picture that a run made, and what the workflow was set to. */
export const Made = Schema.Struct({
  /** To find it by. */
  changes: Changes,
  href: Schema.NullOr(Schema.String),
  by: By,
  /** How long a ComfyUI took, in seconds. It is 0 if it still had all of it. */
  took: Schema.NullOr(Schema.Finite),
  /** How many of its nodes ComfyUI still had, and didn't run. */
  kept: Schema.Int,
  /** What it saved, which can be more than a picture shows. */
  file: Schema.NullOr(Schema.Struct({ name: Schema.String, href: Schema.String }))
})
export type Made = typeof Made.Type

/** The one with these values, in whatever order someone set them. */
export const madeWith = (all: ReadonlyArray<Made>, changes: Changes): Option.Option<Made> =>
  Array.findFirst(all, (each) => Equal.equals(each.changes, changes))
