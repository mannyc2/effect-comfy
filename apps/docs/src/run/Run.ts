/** A run that a page shows: one that goes on, as it is heard of, or one that is over, to play once more. */
import { Array, Equal, type Option, Schema } from "effect"
import { Changes } from "../engine/changes.ts"
import { By, Heard, type RunBroke } from "./Heard.ts"
import {
  endedAt,
  endOf,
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

const working = (run: Run, node: string, at: number | undefined): Run => {
  if (run.node === node) {
    return run
  }
  const over = run.moment.over + (run.node === null ? 0 : 1)
  const recording = at === undefined ? withNext(run.recording, over, node) : startedAt(run.recording, over, node, at)
  return { ...run, node, recording, moment: { over, step: 0 } }
}

const stepping = (run: Run, value: number, max: number, at: number | undefined): Run => ({
  ...run,
  recording: at === undefined ? run.recording : steppedAt(run.recording, run.moment.over, value, max, at),
  moment: { ...run.moment, step: Math.min(value, max - 1) }
})

const ended = (run: Run, at: number | undefined): Run => {
  const recording = at === undefined ? run.recording : endedAt(run.recording, run.moment.over, at)
  return { ...run, mode: "still", recording, moment: endOf(recording), node: null }
}

/** The run after one more event of it. */
export const heard = (run: Run, event: Heard): Run =>
  Heard.match(event, {
    Queued: ({ by }): Run => ({ ...run, by }),
    Cached: ({ nodes }): Run => ({ ...run, recording: withKept(run.recording, nodes) }),
    Executing: ({ at, nodeId }): Run => working(run, nodeId, at),
    // Some nodes say how far they are and never that they started.
    Progress: ({ at, max, nodeId, value }): Run => stepping(working(run, nodeId, at), value, max, at),
    Preview: ({ href }): Run => ({ ...run, preview: href }),
    Executed: (): Run => run,
    Succeeded: ({ at }): Run => ended(run, at)
  })

/** It stops at the node that raised. One that ComfyUI refuses to start has no node at work yet. */
export const broken = (run: Run, { isLost = false, message, nodeId, type }: RunBroke): Run => ({
  ...(nodeId === undefined ? run : working(run, nodeId, undefined)),
  mode: "still",
  broke: { node: nodeId ?? null, type, message, isLost }
})

/** What someone sees of a run that is over, once they move its clock. */
export const movedTo = (run: Run, moment: Moment): Run => ({
  ...run,
  moment,
  preview: null,
  mode: run.mode === "replay" && moment.over >= run.recording.spans.length ? "still" : run.mode
})

/** The run once more, from where its clock is, or from the start if that is the end. */
export const replayed = (run: Run): Run => ({
  ...run,
  mode: "replay",
  preview: null,
  moment: run.moment.over >= run.recording.spans.length ? start : run.moment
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
