/**
 * A run of a workflow on a clock: which node worked when, and in how many
 * steps. The one that a page opens with is worked out from what the recipe
 * costs. A run on a real ComfyUI writes the same.
 */
import { Array, Option, Schema } from "effect"
import type { Cost } from "../data/Collection.ts"
import { fitOf, type Gpu } from "../data/Gpus.ts"
import type { Take } from "../data/RecipePage.ts"

export const Span = Schema.Struct({
  node: Schema.String,
  /** Seconds from the start of the run. */
  from: Schema.Finite,
  to: Schema.Finite,
  /** How many steps it reports. Most nodes report none. */
  steps: Schema.Int
})
export type Span = typeof Span.Type

export const Recording = Schema.Struct({
  spans: Schema.Array(Span),
  seconds: Schema.Finite,
  /** The nodes that didn't run: ComfyUI still had what they gave the last time. */
  kept: Schema.Array(Schema.String)
})
export type Recording = typeof Recording.Type

/** A point in a run: how many of its spans are over, and which step the next one is at. */
export const Moment = Schema.Struct({ over: Schema.Int, step: Schema.Int })
export type Moment = typeof Moment.Type

export const same = (one: Moment, other: Moment): boolean => one.over === other.over && one.step === other.step

/** One after the other, from the start or from a later second. */
const inTurn = (spans: ReadonlyArray<Span>, since = 0): Pick<Recording, "spans" | "seconds"> => {
  const [seconds, placed] = Array.mapAccum(spans, since, (at, { from, to, ...rest }): readonly [number, Span] => {
    const end = at + (to - from)
    return [end, { ...rest, from: at, to: end }]
  })
  return { spans: placed, seconds }
}

/** The recipe's nodes one after the other, as long as each takes on this card. Those that are kept take no time. */
export const recordingOf = (
  takes: ReadonlyArray<Take>,
  cost: Cost,
  gpu: Gpu,
  kept: ReadonlyArray<string>
): Recording => {
  const share = fitOf(cost, gpu).seconds / (Array.reduce(takes, 0, (sum, take) => sum + take.seconds) || 1)
  const run = Array.filter(takes, ({ node }) => !Array.contains(kept, node))
  return {
    ...inTurn(Array.map(run, ({ node, seconds, steps = 0 }) => ({ node, from: 0, to: seconds * share, steps }))),
    kept
  }
}

/** The same run once this node starts after `over` others, whichever was expected there. */
export const withNext = (recording: Recording, over: number, node: string): Recording => {
  const { spans } = recording
  const at = Array.findFirstIndex(spans, (span) => span.node === node)
  return Option.match(
    Option.filter(at, (index) => index > over),
    {
      onNone: () => recording,
      onSome: (index) => ({
        ...recording,
        ...inTurn([
          ...Array.take(spans, over),
          ...Array.take(Array.drop(spans, index), 1),
          ...Array.remove(Array.drop(spans, over), index - over)
        ])
      })
    }
  )
}

/** The spans up to one stay as they are, and those from there on begin at `at`, each as long as was expected. */
const from = (recording: Recording, over: number, at: number): Recording => {
  const { seconds, spans } = inTurn(Array.drop(recording.spans, over), at)
  return { ...recording, spans: [...Array.take(recording.spans, over), ...spans], seconds }
}

const ending = (recording: Recording, over: number, to: number): Recording => ({
  ...recording,
  spans: Option.getOrElse(
    Array.modify(recording.spans, over, (span) => ({ ...span, to })),
    () => recording.spans
  )
})

/** A node was heard to start at this second, after `over` others. It may be one that nobody expected. */
export const startedAt = (recording: Recording, over: number, node: string, at: number): Recording => {
  const isKnown = Array.some(Array.drop(recording.spans, over), (span) => span.node === node)
  const expected = isKnown
    ? withNext(recording, over, node)
    : {
        ...recording,
        spans: [
          ...Array.take(recording.spans, over),
          { node, from: at, to: at, steps: 0 },
          ...Array.drop(recording.spans, over)
        ]
      }
  return from(ending(expected, over - 1, at), over, at)
}

/** The node that is at work had done `value` of its `max` steps at this second. The rest take as long as those did. */
export const steppedAt = (recording: Recording, over: number, value: number, max: number, at: number): Recording => {
  const { spans } = recording
  return Option.match(Array.get(spans, over), {
    onNone: () => recording,
    onSome: ({ from: since }) => {
      const to = since + ((at - since) / Math.max(1, value)) * max
      const stepped = Array.modify(spans, over, (span) => ({ ...span, steps: max, to }))
      return from({ ...recording, spans: Option.getOrElse(stepped, () => spans) }, over + 1, to)
    }
  })
}

/** The run was over at this second. What was expected and never ran is left out. */
export const endedAt = (recording: Recording, over: number, at: number): Recording => {
  const { spans } = ending(recording, over, at)
  return { ...recording, spans: Array.take(spans, over + 1), seconds: at }
}

/** The run without the nodes that ComfyUI still has. */
export const withKept = (recording: Recording, kept: ReadonlyArray<string>): Recording => ({
  ...recording,
  ...inTurn(Array.filter(recording.spans, ({ node }) => !Array.contains(kept, node))),
  kept
})

export const start: Moment = { over: 0, step: 0 }
export const endOf = ({ spans }: Recording): Moment => ({ over: spans.length, step: 0 })
export const isOver = ({ spans }: Recording, { over }: Moment): boolean => over >= spans.length

export const momentAt = (recording: Recording, seconds: number): Moment =>
  seconds >= recording.seconds
    ? endOf(recording)
    : Option.match(
        Array.findFirstWithIndex(recording.spans, ({ to }) => to > seconds),
        {
          onNone: () => endOf(recording),
          onSome: ([{ from: since, steps, to }, over]) => ({
            over,
            step: Math.max(0, Math.min(steps - 1, Math.floor(((seconds - since) / (to - since)) * steps)))
          })
        }
      )

/**
 * How far the picture has come, from 0 for noise to 1. It comes with the steps
 * of the samplers, and is whole once something has made pixels of it.
 */
export const pictureAt = ({ spans }: Recording, { over, step }: Moment): number => {
  const all = Array.reduce(spans, 0, (sum, { steps }) => sum + steps)
  const done = Array.reduce(Array.take(spans, over), step, (sum, { steps }) => sum + steps)
  // A workflow without a sampler has its picture when it is through.
  return over >= spans.length ? 1 : all === 0 ? over / spans.length : 0.94 * (done / all)
}

/** What of a workflow a run has done, for those who show it. */
export const Turn = Schema.Struct({
  done: Schema.Array(Schema.String),
  /** The node that works, and how much of it is done at the end of this step, from 0 to 1. */
  now: Schema.NullOr(
    Schema.Struct({
      node: Schema.String,
      step: Schema.Int,
      steps: Schema.Int,
      share: Schema.Finite,
      /** How long the page has to show this step, in milliseconds. */
      lasts: Schema.Finite
    })
  ),
  /** How far the picture has come, from 0 to 1. */
  picture: Schema.Finite,
  /** The last picture that the run itself sent, while it does. */
  preview: Schema.optional(Schema.String),
  /** What the node that was at work raised. */
  broke: Schema.optional(Schema.Struct({ type: Schema.String, message: Schema.String }))
})
export type Turn = typeof Turn.Type

export const turnOf = (recording: Recording, moment: Moment, rate: number): Turn => {
  const span = Array.get(recording.spans, moment.over)
  return {
    done: [...recording.kept, ...Array.map(Array.take(recording.spans, moment.over), ({ node }) => node)],
    now: Option.getOrNull(
      Option.map(span, ({ from: since, node, steps, to }) => ({
        node,
        step: moment.step,
        steps,
        share: (moment.step + 1) / Math.max(1, steps),
        lasts: Math.round(((to - since) / Math.max(1, steps) / rate) * 1000)
      }))
    ),
    picture: pictureAt(recording, moment)
  }
}

// Long enough to follow, and short enough to stay for.
const longest = 14

/** Where a moment is on the clock, from its start to the end of its step. */
export const around = ({ seconds, spans }: Recording, { over, step }: Moment): readonly [from: number, to: number] =>
  Option.match(Array.get(spans, over), {
    onNone: () => [seconds, seconds],
    onSome: ({ from: since, steps, to }) => {
      const each = (to - since) / Math.max(1, steps)
      return [since + step * each, since + (step + 1) * each]
    }
  })

/** How many times as fast as it ran a page plays it. */
export const rateOf = ({ seconds }: Recording): number => Math.max(1, seconds / longest)
