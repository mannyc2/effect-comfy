/**
 * An eval: every case, tried with every arm, as many times as there are
 * trials, and scored.
 *
 * A **case** is something to try. An **arm** is a version being compared. A
 * **trial** is a repeat. A **cell** is one of each.
 *
 * @since 0.0.5
 */
import { Array, Data, DateTime, Effect, HashMap, Layer, Option, Record, Ref, Result, Stream } from "effect"
import { KeyValueStore, Persistence } from "effect/persistence"
import * as Artifact from "./Artifact.ts"
import type { StoreError } from "./EvalError.ts"
import { artifactsIn } from "./internal/artifacts.ts"
import { failureText } from "./internal/failure.ts"
import { canonical, notJson } from "./internal/json.ts"
import { OnStepCall } from "./internal/records.ts"
import type * as Report from "./Report.ts"
import type { Scorer } from "./Scorer.ts"
import * as Step from "./Step.ts"

/**
 * What `run` is given: a case, an arm with its name, and a trial.
 *
 * @since 0.0.5
 * @category models
 */
export interface CellInput<out Case, out ArmId extends string, out Arm, out Trial> {
  readonly case: Case
  readonly armId: ArmId
  readonly arm: Arm
  readonly trial: Trial
}

/**
 * What a scorer is given: a cell with what `run` made of it.
 *
 * @since 0.0.5
 * @category models
 */
export interface Cell<out Case, out ArmId extends string, out Arm, out Trial, out Output> extends CellInput<
  Case,
  ArmId,
  Arm,
  Trial
> {
  readonly output: Output
}

/**
 * A cell that has ended: its output, `None` when `run` failed, the grades that
 * scorers made with `Scorer.grade` gave it, by name, and what the report says
 * of it. A grade is missing when the cell or its judge failed.
 *
 * @since 0.0.5
 * @category models
 */
export interface EndedCell<
  out Case,
  out ArmId extends string,
  out Arm,
  out Trial,
  out Output,
  out Grades = unknown
> extends Cell<Case, ArmId, Arm, Trial, Option.Option<Output>> {
  readonly grades: Partial<Grades>
  readonly report: Report.Cell
}

/**
 * An eval to run, which `make` gives.
 *
 * @since 0.0.5
 * @category models
 */
export interface Eval<Case, ArmId extends string, Arm, Trial, Output, E, R> {
  readonly name: string
  readonly cases: ReadonlyArray<Case>
  readonly arms: Readonly<Record<ArmId, Arm>>
  readonly trials: ReadonlyArray<Trial>
  readonly run: (cell: CellInput<Case, ArmId, Arm, Trial>) => Effect.Effect<Output, E, R>
}

/**
 * What an eval gives when it is done: the report to save, and the cells with
 * their outputs and grades, in the order of the cases.
 *
 * @since 0.0.5
 * @category models
 */
export interface Ran<Case, ArmId extends string, Arm, Trial, Output, Name extends string, Grades = unknown> {
  readonly report: Report.Report<ArmId, Name>
  readonly cells: ReadonlyArray<EndedCell<Case, ArmId, Arm, Trial, Output, Grades>>
}

/**
 * What `stream` gives: each cell as it starts and as it ends, and last what
 * `run` gives.
 *
 * @since 0.0.5
 * @category models
 */
export type Event<Started, Ended, Finished> = Data.TaggedEnum<{
  readonly Started: { readonly cell: Started }
  readonly Ended: { readonly cell: Ended }
  readonly Finished: { readonly ran: Finished }
}>

interface EventOf extends Data.TaggedEnum.WithGenerics<3> {
  readonly taggedEnum: Event<this["A"], this["B"], this["C"]>
}

/**
 * Makes and tells apart the events of `stream`: `Event.$is("Ended")`,
 * `Event.$match`.
 *
 * @since 0.0.5
 * @category models
 */
export const Event = Data.taggedEnum<EventOf>()

type EventsOf<Case, ArmId extends string, Arm, Trial, Output, Name extends string, Grades = unknown> = Event<
  CellInput<Case, ArmId, Arm, Trial>,
  EndedCell<Case, ArmId, Arm, Trial, Output, Grades>,
  Ran<Case, ArmId, Arm, Trial, Output, Name, Grades>
>

interface Identified {
  readonly id: string
}

/**
 * Describes an eval. `run` makes one cell's output, as any Effect does; what
 * it should not make twice, it makes with a `Step`.
 *
 * - Each case and trial has an `id`, by which cells are paired, and anything
 *   else besides. A case is compared with its older self by its JSON, so it
 *   holds nothing else: a photo in one is an `Artifact`, and a date a text.
 *   Running an eval with another case dies before anything is made.
 * - `arms` are the versions by name, such as two system messages, or two
 *   settings of a workflow.
 * - `trials` has one entry for a single try. What differs between tries, such
 *   as a seed, goes in the entry, and from there into a step's payload.
 *
 * @since 0.0.5
 * @category constructors
 */
export const make = <
  Case extends Identified,
  Output,
  E,
  R,
  const Arms extends Readonly<Record<string, unknown>>,
  Trial extends Identified
>(options: {
  readonly name: string
  readonly cases: ReadonlyArray<Case>
  readonly arms: Arms
  readonly trials: ReadonlyArray<Trial>
  readonly run: (cell: CellInput<Case, keyof Arms & string, Arms[keyof Arms], Trial>) => Effect.Effect<Output, E, R>
}): Eval<Case, keyof Arms & string, Arms[keyof Arms], Trial, Output, E, R> => options

/**
 * How `run` and `stream` run an eval.
 *
 * @since 0.0.5
 * @category models
 */
export interface Options<Scorers, Headline extends string = string> {
  /** What scores each cell. Scorers can change between runs: the cells are read back. */
  readonly scorers: Scorers
  /** The score that decides. With many scores, one looks better by chance, so `Compare` warns when asked for another. */
  readonly headline?: Headline | undefined
  /** How many cells run at once: 4 unless said otherwise. */
  readonly concurrency?: number | undefined
}

type CellScorer<Case, ArmId extends string, Arm, Trial, Output, R> = Scorer<
  Cell<Case, ArmId, Arm, Trial, Output>,
  string,
  R
>

// The scorers of an eval, which don't tell it the types of its cells.
type ScorersOf<Case, ArmId extends string, Arm, Trial, Output> = ReadonlyArray<
  CellScorer<NoInfer<Case>, NoInfer<ArmId>, NoInfer<Arm>, NoInfer<Trial>, NoInfer<Output>, unknown>
>

type NameOf<AScorer> = AScorer extends Scorer<never, infer Name, unknown> ? Name : never

type ServicesOf<AScorer> = AScorer extends Scorer<never, string, infer R> ? R : never

// The grades of every scorer together. Each is put where a function takes it, since what one function takes for
// several is all of them at once.
type Takes<AScorer> = AScorer extends Scorer<never, string, unknown, infer Grades> ? (grades: Grades) => void : never
type GradesOf<AScorer> = Takes<AScorer> extends (grades: infer Grades) => void ? Grades : never

const repeated = (ids: ReadonlyArray<string>): ReadonlyArray<string> =>
  Record.keys(
    Record.filter(
      Array.groupBy(ids, (id) => id),
      (same) => same.length > 1
    )
  )

// Cells are told apart by these names, so two of one name are a mistake in the program.
const checkNames = (named: Readonly<Record<string, ReadonlyArray<string>>>): Effect.Effect<void> =>
  Effect.forEach(
    Record.toEntries(named),
    ([kind, ids]) =>
      Effect.forEach(repeated(ids), (id) => Effect.die(new Error(`Two ${kind} are named ${id}`)), { discard: true }),
    { discard: true }
  )

// A case is compared with its older self by its JSON, so an edit to what that doesn't say would go unseen.
const checkCases = (cases: ReadonlyArray<Identified>): Effect.Effect<void> =>
  Effect.forEach(
    cases,
    (each) =>
      Array.match(notJson(each), {
        onEmpty: () => Effect.void,
        onNonEmpty: (paths) => Effect.die(new Error(`Case ${each.id} is not JSON: ${Array.join(paths, ", ")}`))
      }),
    { discard: true }
  )

// Every cell of an eval, in the order they start.
const cellsOf = <Case, ArmId extends string, Arm, Trial, Output, E, R>(
  self: Eval<Case, ArmId, Arm, Trial, Output, E, R>
): ReadonlyArray<CellInput<Case, ArmId, Arm, Trial>> =>
  Array.flatMap(self.cases, (each) =>
    Array.flatMap(self.trials, (trial) =>
      // The arms of a pair one after the other, so that an eval stopped early has whole pairs.
      Record.collect(self.arms, (armId, arm) => ({ case: each, armId, arm, trial }))
    )
  )

// What an effect gives, with the calls of steps it made, in the order they ended.
const withCalls = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const calls = yield* Ref.make<ReadonlyArray<Step.StepCall>>([])
  const value = yield* Effect.provideService(effect, OnStepCall, (call) =>
    Ref.update(calls, (all) => Array.append(all, call))
  )
  return [value, yield* Ref.get(calls)] as const
})

const nameOf = (cell: CellInput<Identified, string, unknown, Identified>): string =>
  canonical([cell.case.id, cell.trial.id, cell.armId])

// An eval that is ready to run: its events up to the last, and what it finishes with once they are read.
const prepare = Effect.fnUntraced(function* <
  Case extends Identified,
  ArmId extends string,
  Arm,
  Trial extends Identified,
  Output,
  E,
  R,
  R2
>(
  self: Eval<Case, ArmId, Arm, Trial, Output, E, R>,
  options: Options<ReadonlyArray<CellScorer<Case, ArmId, Arm, Trial, Output, R2>>>
) {
  yield* checkNames({
    cases: Array.map(self.cases, ({ id }) => id),
    trials: Array.map(self.trials, ({ id }) => id),
    scores: Array.flatMap(options.scorers, ({ names }) => names),
    grades: Array.flatMap(options.scorers, ({ gradeNames }) => gradeNames)
  })
  yield* checkCases(self.cases)
  const madeAt = yield* DateTime.now
  const scores = yield* Effect.forEach(options.scorers, ({ names, onFailure, source }) =>
    Effect.map(source, (made) =>
      Array.map(names, (name) => [name, { source: made, ...(onFailure === undefined ? {} : { onFailure }) }] as const)
    )
  )
  const ended = yield* Ref.make(HashMap.empty<string, EndedCell<Case, ArmId, Arm, Trial, Output>>())

  const runCell = Effect.fn("Eval.cell")(function* (cell: CellInput<Case, ArmId, Arm, Trial>) {
    yield* Effect.annotateCurrentSpan({ case: cell.case.id, arm: cell.armId, trial: cell.trial.id })
    const { hash } = yield* Step.StepCache
    const [made, steps] = yield* withCalls(Effect.result(self.run(cell)))
    const output = Result.getSuccess(made)
    const failure = Result.isFailure(made) ? { error: yield* failureText(made.failure) } : {}
    const [scored, scorerSteps] = yield* withCalls(
      Option.match(output, {
        onNone: () => Effect.succeed([]),
        onSome: (value) => Effect.forEach(options.scorers, (scorer) => scorer.score({ ...cell, output: value }))
      })
    )
    const done: EndedCell<Case, ArmId, Arm, Trial, Output> = {
      ...cell,
      output,
      grades: Array.reduce(scored, {}, (all, { grades }) => ({ ...all, ...grades })),
      report: {
        caseId: cell.case.id,
        caseHash: yield* hash(cell.case),
        armId: cell.armId,
        trialId: cell.trial.id,
        ...failure,
        scores: Record.fromEntries(Array.flatMap(scored, ({ scores: given }) => given)),
        artifacts: Option.match(output, { onNone: () => [], onSome: (value) => artifactsIn(value) }),
        steps,
        scorerSteps
      }
    }
    yield* Ref.update(ended, (all) => HashMap.set(all, nameOf(cell), done))
    return done
  })

  const events = Stream.flatMap(
    Stream.fromIterable(cellsOf(self)),
    (cell) =>
      Stream.concat(
        Stream.succeed(Event.Started({ cell })),
        Stream.fromEffect(Effect.map(runCell(cell), (done) => Event.Ended({ cell: done })))
      ),
    { concurrency: options.concurrency ?? 4 }
  )

  const finish = Effect.map(Ref.get(ended), (all): Ran<Case, ArmId, Arm, Trial, Output, string> => {
    // Cells end in any order.
    const cells = Array.getSomes(Array.map(cellsOf(self), (cell) => HashMap.get(all, nameOf(cell))))
    return {
      report: {
        name: self.name,
        madeAt,
        arms: Record.keys(self.arms),
        ...(options.headline === undefined ? {} : { headline: options.headline }),
        scores: Record.fromEntries(Array.flatten(scores)),
        cells: Array.map(cells, ({ report }) => report)
      },
      cells
    }
  })

  return { events, finish }
})

/**
 * Runs an eval as `run` does, and gives an event as each cell starts and ends,
 * to show how far it is. The last event, `Finished`, has what `run` gives.
 *
 * @since 0.0.5
 * @category running
 */
export function stream<
  Case extends Identified,
  ArmId extends string,
  Arm,
  Trial extends Identified,
  Output,
  E,
  R,
  const Scorers extends ScorersOf<Case, ArmId, Arm, Trial, Output>
>(
  self: Eval<Case, ArmId, Arm, Trial, Output, E, R>,
  options: Options<Scorers, NoInfer<NameOf<Scorers[number]>>>
): Stream.Stream<
  EventsOf<Case, ArmId, Arm, Trial, Output, NameOf<Scorers[number]>, GradesOf<Scorers[number]>>,
  StoreError,
  R | ServicesOf<Scorers[number]> | Step.StepCache
>
export function stream<Case extends Identified, ArmId extends string, Arm, Trial extends Identified, Output, E, R, R2>(
  self: Eval<Case, ArmId, Arm, Trial, Output, E, R>,
  options: Options<ReadonlyArray<CellScorer<Case, ArmId, Arm, Trial, Output, R2>>>
): Stream.Stream<EventsOf<Case, ArmId, Arm, Trial, Output, string>, StoreError, R | R2 | Step.StepCache> {
  return Stream.unwrap(
    Effect.map(prepare(self, options), ({ events, finish }) =>
      Stream.concat(events, Stream.fromEffect(Effect.map(finish, (ran) => Event.Finished({ ran }))))
    )
  )
}

/**
 * Runs every cell of an eval, a few at a time, scores them, and gives the
 * report.
 *
 * - A cell whose `run` or scorer fails is reported as failed, and the others
 *   go on. The next run tries it again.
 * - A `StoreError` ends the eval, since it says nothing about an arm, and so
 *   does a defect. What was made is kept: run it again to go on.
 *
 * @since 0.0.5
 * @category running
 */
export function run<
  Case extends Identified,
  ArmId extends string,
  Arm,
  Trial extends Identified,
  Output,
  E,
  R,
  const Scorers extends ScorersOf<Case, ArmId, Arm, Trial, Output>
>(
  self: Eval<Case, ArmId, Arm, Trial, Output, E, R>,
  options: Options<Scorers, NoInfer<NameOf<Scorers[number]>>>
): Effect.Effect<
  Ran<Case, ArmId, Arm, Trial, Output, NameOf<Scorers[number]>, GradesOf<Scorers[number]>>,
  StoreError,
  R | ServicesOf<Scorers[number]> | Step.StepCache
>
export function run<Case extends Identified, ArmId extends string, Arm, Trial extends Identified, Output, E, R, R2>(
  self: Eval<Case, ArmId, Arm, Trial, Output, E, R>,
  options: Options<ReadonlyArray<CellScorer<Case, ArmId, Arm, Trial, Output, R2>>>
): Effect.Effect<Ran<Case, ArmId, Arm, Trial, Output, string>, StoreError, R | R2 | Step.StepCache> {
  return Effect.flatMap(prepare(self, options), ({ events, finish }) => Effect.andThen(Stream.runDrain(events), finish))
}

/**
 * Keeps results and pictures in one `KeyValueStore`: the `Step.StepCache` and
 * the `Artifact.Artifacts` an eval needs.
 *
 * Give it `KeyValueStore.layerSql` over SQLite to keep them between runs.
 * `KeyValueStore.layerFileSystem` writes each file in place, so a run stopped
 * in the middle of a write leaves half a file, which later runs fail on.
 *
 * It is built anew in each place it is provided, so two evals of one program can
 * keep theirs in two stores. Two over one store find what the other has kept, but
 * only under one layer around both does an equal call that still runs serve both.
 *
 * @since 0.0.5
 * @category layers
 */
export const layer: Layer.Layer<Step.StepCache | Artifact.Artifacts, never, KeyValueStore.KeyValueStore> = Layer.fresh(
  Layer.mergeAll(Step.layer.pipe(Layer.provide(Persistence.layerKvs)), Artifact.layer)
)

/**
 * Keeps results and pictures in memory, for tests and for a dry run, whose
 * made-up pictures must not be kept as real ones.
 *
 * @since 0.0.5
 * @category layers
 */
export const layerMemory: Layer.Layer<Step.StepCache | Artifact.Artifacts> = Layer.provide(
  layer,
  KeyValueStore.layerMemory
)
