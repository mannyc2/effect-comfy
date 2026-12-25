/** What the runs on someone's own machine say about the guesses for it. */
import { Array, Number, Option, Record, Schema } from "effect"
import { Cost } from "../data/Collection.ts"
import { guessOn, isSame, type Learned, type Machine, stepOn } from "./fit.ts"

/** One run that was watched to its end. No words and no pictures of it, only what it cost. */
export const Run = Schema.Struct({
  /** The id of its workflow. */
  workflow: Schema.String,
  /** What was guessed for it. */
  cost: Cost,
  /** From when ComfyUI began with it. */
  seconds: Schema.Finite,
  /** The seconds of a step, without the first, in which ComfyUI still hands the model over. */
  step: Schema.optionalKey(Schema.Finite),
  /** It had to read its files first. */
  isFirst: Schema.Boolean
})
export type Run = typeof Run.Type

const medianOf = (values: ReadonlyArray<number>): Option.Option<number> => {
  const sorted = Array.sort(values, Number.Order)
  const middle = (sorted.length - 1) / 2
  return Option.map(
    Option.all([Array.get(sorted, Math.floor(middle)), Array.get(sorted, Math.ceil(middle))]),
    ([one, other]) => (one + other) / 2
  )
}

/** How much slower than guessed a run was. A first run without steps says nothing, as most of it is reading. */
const timesOf = ({ cost, isFirst, seconds, step }: Run, machine: Machine): Option.Option<number> =>
  step !== undefined && cost.step > 0
    ? Option.some(step / stepOn(cost, machine))
    : isFirst
      ? Option.none()
      : Option.some(seconds / guessOn(cost, machine))

const timesIn = (runs: ReadonlyArray<Run>, machine: Machine) =>
  Option.map(medianOf(Array.getSomes(Array.map(runs, (run) => timesOf(run, machine)))), (times) => ({
    times,
    runs: runs.length
  }))

/** The seconds of runs of one workflow that had its files in memory, and of those that read them first. */
const pairOf = (runs: ReadonlyArray<Run>, cost: Cost) => {
  const secondsOf = (isFirst: boolean) =>
    Array.map(
      Array.filter(runs, (run) => run.isFirst === isFirst && isSame(run.cost, cost)),
      ({ seconds }) => seconds
    )
  return { first: medianOf(secondsOf(true)), again: medianOf(secondsOf(false)), runs: secondsOf(false).length }
}

// Less than this is lost in what else differs between two runs.
const least = { files: 1, seconds: 0.5 }

export const learnedFrom = (runs: ReadonlyArray<Run>, machine: Machine): Option.Option<Learned> =>
  Option.map(timesIn(runs, machine), (all) => {
    const costs = Array.dedupeWith(
      Array.map(runs, ({ cost }) => cost),
      isSame
    )
    const pairs = Array.map(costs, (cost) => ({ cost, ...pairOf(runs, cost) }))
    const families = Array.dedupe(Array.flatMap(costs, ({ family }) => (family === undefined ? [] : [family])))
    return {
      ...all,
      families: Record.getSomes(
        Record.fromEntries(
          Array.map(families, (family) => [
            family,
            timesIn(
              Array.filter(runs, ({ cost }) => cost.family === family),
              machine
            )
          ])
        )
      ),
      same: Array.getSomes(
        Array.map(pairs, ({ again, cost, runs: count }) => Option.map(again, (seconds) => ({ cost, seconds, runs: count })))
      ),
      ...Record.getSomes({
        // The first run of a workflow took longer than the next by what it read.
        disk: medianOf(
          Array.getSomes(
            Array.map(pairs, ({ again, cost, first }) =>
              Option.flatMap(Option.all([first, again]), ([one, other]) =>
                one - other > least.seconds && cost.files > least.files
                  ? Option.some(cost.files / (one - other))
                  : Option.none()
              )
            )
          )
        )
      })
    }
  })
