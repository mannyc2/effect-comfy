/**
 * Whether one version scored better than another, and how sure that is.
 *
 * Two arms are compared case by case: the same case and trial of each make a
 * pair, differences are averaged within a case, and the cases are what the
 * test counts. Ten seeds of one case are not ten pieces of evidence.
 *
 * @since 0.0.5
 */
import { Array, Equal, Option, Order, pipe, Predicate, Record, Result, Schema } from "effect"
import { FEWEST, mean, signFlip } from "./internal/statistics.ts"
import { type Cell, type Report, Score } from "./Report.ts"

/**
 * One cell's score, for `scores`: a number, or why there is none. The cell
 * `failed`, it was made but its scorer failed (`unscored`), or the question
 * did not apply to it (`skipped`). `NaN` and infinities count as `unscored`.
 *
 * @since 0.0.5
 * @category models
 */
export interface Scored {
  readonly caseId: string
  readonly trialId: string
  readonly score: number | "failed" | "unscored" | "skipped"
}

/**
 * A pair that was not compared, and why:
 *
 * - `failed`: a cell failed, and the score does not say what that is worth.
 * - `unscored`: a cell was made, but its scorer failed.
 * - `skipped`: only one arm skipped the score.
 * - `missing`: one arm has no such cell.
 * - `repeated`: an arm has several scores for this case and trial, and nothing
 *   says which to take.
 * - `edited`: the case was edited between the two reports.
 *
 * @since 0.0.5
 * @category models
 */
export const LeftOut = Schema.Struct({
  caseId: Schema.String,
  trialId: Schema.String,
  reason: Schema.Literals(["failed", "unscored", "skipped", "missing", "repeated", "edited"])
})

/**
 * @since 0.0.5
 * @category models
 */
export type LeftOut = typeof LeftOut.Type

/**
 * How many of each arm's cells have no score for one reason. `pValue` compares
 * how often that happens, when enough cases differ in it.
 *
 * @since 0.0.5
 * @category models
 */
export const Failures = Schema.Struct({
  baseline: Schema.Int,
  candidate: Schema.Int,
  pValue: Schema.Option(Schema.Finite)
})

/**
 * @since 0.0.5
 * @category models
 */
export type Failures = typeof Failures.Type

// What a comparison leaves out, whatever kind of score it compares.
const incomplete = {
  leftOut: Schema.Array(LeftOut),
  failed: Failures,
  unscored: Failures,
  warnings: Schema.Array(Schema.String)
}

/**
 * What comparing two arms gives.
 *
 * `Numbers`, for a score that is a number, or yes or no (1 or 0):
 *
 * - `verdict` is `higher` or `lower` when the candidate's scores are, by a
 *   difference the test finds at 0.05; whether that is better is the score's
 *   business. `unclear` when it finds none. `tooFewCases` when fewer than 6
 *   cases differ, since the test could then find nothing. `identical` when
 *   both arms made the same calls.
 * - `baseline` and `candidate` are the mean scores of the pairs, each case
 *   counting once, and `difference` is the candidate's less the baseline's.
 * - `interval` holds every difference the test would not reject, `pValue` is
 *   the test's, and `detectable` the smallest difference it had an 80% chance
 *   of finding.
 * - `higher`, `lower` and `tied` count cases.
 *
 * `Labels`, for a score that is a label, counts each arm's labels in the pairs
 * where both have one: there is no difference to test.
 *
 * Both say what they leave out:
 *
 * - `leftOut` lists the pairs not compared. When it is not empty the
 *   comparison is incomplete: read `failed` and `unscored` beside it.
 * - `failed` counts each arm's cells that failed, and `unscored` those that
 *   were made but not scored, which says nothing against the arm.
 * - `warnings` says what else to know before believing it.
 *
 * `Incomparable` says why there is no comparison at all.
 *
 * @since 0.0.5
 * @category models
 */
export const Comparison = Schema.TaggedUnion({
  Numbers: {
    verdict: Schema.Literals(["higher", "lower", "unclear", "tooFewCases", "identical"]),
    baseline: Schema.Finite,
    candidate: Schema.Finite,
    difference: Schema.Finite,
    interval: Schema.Option(Schema.Struct({ low: Schema.Finite, high: Schema.Finite })),
    pValue: Schema.Option(Schema.Finite),
    detectable: Schema.Option(Schema.Finite),
    pairs: Schema.Int,
    higher: Schema.Int,
    lower: Schema.Int,
    tied: Schema.Int,
    ...incomplete
  },
  Labels: {
    baseline: Schema.Record(Schema.String, Schema.Int),
    candidate: Schema.Record(Schema.String, Schema.Int),
    ...incomplete
  },
  Incomparable: { reason: Schema.String }
})

/**
 * @since 0.0.5
 * @category models
 */
export type Comparison = typeof Comparison.Type

/**
 * @since 0.0.5
 * @category models
 */
export type Numbers = typeof Comparison.cases.Numbers.Type

/**
 * @since 0.0.5
 * @category models
 */
export type Labels = typeof Comparison.cases.Labels.Type

// Why a cell has no score. Of two reasons in one pair, the first here is given.
const REASONS = ["repeated", "failed", "unscored", "skipped"] as const

type Reason = (typeof REASONS)[number]

// What a cell gave: a score, or why there is none.
type Given<A> = Result.Result<A, Reason>

const without = (reason: Reason): Given<never> => Result.fail(reason)

interface Row<out A> {
  readonly caseId: string
  readonly trialId: string
  readonly given: Given<A>
}

// `None` for an arm that has no such cell.
interface Pair<out A> {
  readonly caseId: string
  readonly trialId: string
  readonly baseline: Option.Option<Given<A>>
  readonly candidate: Option.Option<Given<A>>
}

// What the cells gave by case, then by trial.
type Table<A> = Readonly<Record<string, Readonly<Record<string, Given<A>>>>>

const tableOf = <A>(rows: ReadonlyArray<Row<A>>): Table<A> =>
  Record.map(
    Array.groupBy(rows, ({ caseId }) => caseId),
    (ofCase) =>
      Record.map(
        Array.groupBy(ofCase, ({ trialId }) => trialId),
        ([first, ...others]) => (Array.isReadonlyArrayNonEmpty(others) ? Result.fail("repeated") : first.given)
      )
  )

const keysOfEither = (
  a: Option.Option<Readonly<Record<string, unknown>>>,
  b: Option.Option<Readonly<Record<string, unknown>>>
): ReadonlyArray<string> => Array.dedupe(Array.flatMap(Array.getSomes([a, b]), (table) => Record.keys(table)))

const pairsOf = <A>(baseline: Table<A>, candidate: Table<A>): ReadonlyArray<Pair<A>> =>
  Array.flatMap(keysOfEither(Option.some(baseline), Option.some(candidate)), (caseId) => {
    const before = Record.get(baseline, caseId)
    const after = Record.get(candidate, caseId)
    return Array.map(keysOfEither(before, after), (trialId) => ({
      caseId,
      trialId,
      baseline: Option.flatMap(before, (trials) => Record.get(trials, trialId)),
      candidate: Option.flatMap(after, (trials) => Record.get(trials, trialId))
    }))
  })

// One number per case: the mean of `f` over its pairs.
const byCase = <A extends { readonly caseId: string }>(
  pairs: ReadonlyArray<A>,
  f: (pair: A) => number
): ReadonlyArray<number> =>
  Array.map(Record.values(Array.groupBy(pairs, ({ caseId }) => caseId)), (ofCase) =>
    mean(Array.map(ofCase, (pair) => f(pair)))
  )

const gave = <A>(outcome: Option.Option<Given<A>>, reason: Reason): boolean =>
  Option.exists(outcome, (given) => Result.isFailure(given) && given.failure === reason)

// How much more often the candidate's cells have no score for this reason, for each case both arms tried.
const failuresOf = <A>(pairs: ReadonlyArray<Pair<A>>, reason: Reason): Failures => {
  const tested = signFlip(
    byCase(
      Array.filter(pairs, ({ baseline, candidate }) => Option.isSome(baseline) && Option.isSome(candidate)),
      ({ baseline, candidate }) => (gave(candidate, reason) ? 1 : 0) - (gave(baseline, reason) ? 1 : 0)
    )
  )
  return {
    baseline: Array.countBy(pairs, ({ baseline }) => gave(baseline, reason)),
    candidate: Array.countBy(pairs, ({ candidate }) => gave(candidate, reason)),
    pValue: Option.map(tested, ({ pValue }) => pValue)
  }
}

interface Compared<out A> {
  readonly caseId: string
  readonly baseline: A
  readonly candidate: A
}

/**
 * Pairs two arms' cells, and tells the pairs where both have a score from
 * those left out. `onFailure` is the score of a cell that failed, if it has
 * one: a cell that was made but not scored never gets it, since that says
 * nothing against the arm.
 */
const match = <A>(baseline: ReadonlyArray<Row<A>>, candidate: ReadonlyArray<Row<A>>, onFailure: Option.Option<A>) => {
  const pairs = Array.filter(
    pairsOf(tableOf(baseline), tableOf(candidate)),
    (pair) => !(gave(pair.baseline, "skipped") && gave(pair.candidate, "skipped"))
  )
  const worth = (given: Given<A>): Given<A> =>
    Result.isFailure(given) && given.failure === "failed" ? Result.fromOption(onFailure, () => "failed") : given
  const [compared, leftOut] = Array.partition(
    pairs,
    ({ caseId, trialId, ...pair }): Result.Result<Compared<A>, LeftOut> => {
      const both = Option.all(pair)
      if (Option.isNone(both)) {
        return Result.fail({ caseId, trialId, reason: "missing" })
      }
      const before = worth(both.value.baseline)
      const after = worth(both.value.candidate)
      if (Result.isSuccess(before) && Result.isSuccess(after)) {
        return Result.succeed({ caseId, baseline: before.success, candidate: after.success })
      }
      const given = Array.getFailures([before, after])
      const reason = Option.getOrElse(
        Array.findFirst(REASONS, (each) => Array.contains(given, each)),
        () => "skipped" as const
      )
      return Result.fail({ caseId, trialId, reason })
    }
  )
  return { compared, rest: { leftOut, failed: failuresOf(pairs, "failed"), unscored: failuresOf(pairs, "unscored") } }
}

const numberOr = (score: number): Given<number> =>
  Number.isFinite(score) ? Result.succeed(score) : Result.fail("unscored")

// Differences this small are rounding, not a case that went one way.
const isTie = (difference: number): boolean => Math.abs(difference) < 1e-9

const numbersOf = (
  baseline: ReadonlyArray<Row<number>>,
  candidate: ReadonlyArray<Row<number>>,
  onFailure: number | undefined
): Numbers => {
  const { compared, rest } = match(baseline, candidate, Option.fromUndefinedOr(onFailure))
  const differences = byCase(compared, (pair) => pair.candidate - pair.baseline)
  const difference = mean(differences)
  const tested = signFlip(differences)
  return Comparison.cases.Numbers.make({
    verdict: Option.match(tested, {
      onNone: () => "tooFewCases",
      onSome: ({ pValue }) => (pValue > 0.05 ? "unclear" : difference > 0 ? "higher" : "lower")
    }),
    baseline: mean(byCase(compared, (pair) => pair.baseline)),
    candidate: mean(byCase(compared, (pair) => pair.candidate)),
    difference,
    interval: Option.map(tested, ({ interval }) => interval),
    pValue: Option.map(tested, ({ pValue }) => pValue),
    detectable: Option.map(tested, ({ detectable }) => detectable),
    pairs: compared.length,
    higher: Array.countBy(differences, (each) => each > 0 && !isTie(each)),
    lower: Array.countBy(differences, (each) => each < 0 && !isTie(each)),
    tied: Array.countBy(differences, (each) => isTie(each)),
    ...rest,
    warnings: []
  })
}

/**
 * Compares two arms' scores, for a program with cells of its own rather than
 * a `Report`. `onFailure` is the score of a cell that failed; left out, its
 * pair is not compared. A cell that was not scored has none either way.
 *
 * **Example** (Comparing two sets of scores)
 *
 * ```ts import.meta.vitest
 * import { Compare } from "effect-comfy/eval"
 *
 * const arm = (scores: ReadonlyArray<number>) =>
 *   scores.map((score, index) => ({ caseId: `case ${index}`, trialId: "1", score }))
 *
 * const before = arm([0.5, 0.6, 0.4, 0.7, 0.5, 0.6])
 * const after = arm([0.6, 0.8, 0.5, 0.8, 0.7, 0.9])
 *
 * const { higher, verdict } = Compare.scores(before, after)
 *
 * verdict // => "higher"
 * higher // => 6
 * ```
 *
 * @since 0.0.5
 * @category comparing
 */
export const scores = (
  baseline: ReadonlyArray<Scored>,
  candidate: ReadonlyArray<Scored>,
  options?: { readonly onFailure?: number | undefined }
): Numbers => {
  const rows = (scored: ReadonlyArray<Scored>): ReadonlyArray<Row<number>> =>
    Array.map(scored, ({ caseId, score, trialId }) => ({
      caseId,
      trialId,
      given: Predicate.isString(score) ? Result.fail(score) : numberOr(score)
    }))
  return numbersOf(rows(baseline), rows(candidate), options?.onFailure)
}

// -----------------------------------------------------------------------------
// Reports
// -----------------------------------------------------------------------------

interface Side {
  readonly name: string
  readonly cells: ReadonlyArray<Cell>
}

/**
 * What each cell gave for the score `name`, as `read` takes it. A cell that
 * failed was never scored. One without its score, or with a failed one, was
 * made all the same, and its scorer is what failed.
 */
const rowsOf = <A>({ cells }: Side, name: string, read: (score: Score) => Given<A>): ReadonlyArray<Row<A>> =>
  Array.map(cells, ({ caseId, error, scores: given, trialId }) => ({
    caseId,
    trialId,
    given:
      error === undefined
        ? Option.match(Record.get(given, name), {
            onNone: () => without("unscored"),
            onSome: (score) => read(score)
          })
        : Result.fail("failed")
  }))

const asNumber = (score: Score): Given<number> =>
  Score.match(score, {
    Number: ({ value }) => numberOr(value),
    Boolean: ({ value }) => Result.succeed(value ? 1 : 0),
    Label: () => without("skipped"),
    Skipped: () => without("skipped"),
    Failed: () => without("unscored")
  })

const asLabel = (score: Score): Given<string> =>
  Score.match(score, {
    Number: () => without("skipped"),
    Boolean: () => without("skipped"),
    Label: ({ value }) => Result.succeed(value),
    Skipped: () => without("skipped"),
    Failed: () => without("unscored")
  })

const hasLabel = ({ cells }: Side, name: string): boolean =>
  Array.some(cells, (cell) => Option.exists(Record.get(cell.scores, name), (score) => Score.guards.Label(score)))

const count = (labels: ReadonlyArray<string>): Readonly<Record<string, number>> =>
  Record.map(
    Array.groupBy(labels, (label) => label),
    (same) => same.length
  )

// The calls that made a cell. Cells with equal calls have one result between them.
const callsOf = (cell: Cell): string =>
  Array.join(
    Array.sort(
      Array.map(cell.steps, ({ key }) => key),
      Order.String
    ),
    " "
  )

const madeAlike = (baseline: Side, candidate: Side): boolean => {
  const calls = ({ cells }: Side) =>
    Record.map(
      Array.groupBy(cells, ({ caseId }) => caseId),
      (trials) => Record.fromIterableWith(trials, (cell) => [cell.trialId, callsOf(cell)])
    )
  return (
    Array.some(baseline.cells, ({ steps }) => Array.isReadonlyArrayNonEmpty(steps)) &&
    Equal.equals(calls(baseline), calls(candidate))
  )
}

// Cases whose trials were all one result, so that they count as one try.
const repeats = ({ cells, name }: Side): ReadonlyArray<string> => {
  const cases = Array.filter(
    Record.values(Array.groupBy(cells, ({ caseId }) => caseId)),
    (trials) => trials.length > 1 && Array.isReadonlyArrayNonEmpty(trials[0].steps)
  )
  const same = Array.countBy(cases, (trials) => Array.dedupe(Array.map(trials, (cell) => callsOf(cell))).length === 1)
  return same === 0
    ? []
    : [`${name} made one result for every trial in ${same} of ${cases.length} cases: is the trial in a step's payload?`]
}

// The texts `Step.annotate` was given, such as a server's version. Its numbers are amounts, which differ anyway.
const notesOf = ({ cells }: Side): Readonly<Record<string, ReadonlyArray<string>>> =>
  pipe(
    Array.flatMap(cells, ({ steps }) => steps),
    Array.flatMap(({ notes, step }) =>
      Record.collect(
        Record.filter(notes, (value) => Predicate.isString(value)),
        (name, value) => ({ name: `${step}: ${name}`, value })
      )
    ),
    Array.groupBy(({ name }) => name),
    Record.map((noted) => Array.sort(Array.dedupe(Array.map(noted, ({ value }) => value)), Order.String))
  )

const madeUnlike = (baseline: Side, candidate: Side): ReadonlyArray<string> => {
  const after = notesOf(candidate)
  return Array.getSomes(
    Record.collect(notesOf(baseline), (name, before) =>
      Option.map(
        Option.filter(Record.get(after, name), (values) => !Equal.equals(values, before)),
        (values) =>
          `${name} was ${Array.join(before, ", ")} for ${baseline.name} and ${Array.join(values, ", ")} for ${candidate.name}`
      )
    )
  )
}

const compare = (
  baseline: Side,
  candidate: Side,
  name: string,
  onFailure: number | undefined
): Exclude<Comparison, { readonly _tag: "Incomparable" }> => {
  const warnings = [...repeats(baseline), ...repeats(candidate), ...madeUnlike(baseline, candidate)]
  if (hasLabel(baseline, name) || hasLabel(candidate, name)) {
    const { compared, rest } = match(
      rowsOf(baseline, name, (score) => asLabel(score)),
      rowsOf(candidate, name, (score) => asLabel(score)),
      Option.none()
    )
    return Comparison.cases.Labels.make({
      baseline: count(Array.map(compared, (pair) => pair.baseline)),
      candidate: count(Array.map(compared, (pair) => pair.candidate)),
      ...rest,
      warnings
    })
  }
  const numbers = numbersOf(
    rowsOf(baseline, name, (score) => asNumber(score)),
    rowsOf(candidate, name, (score) => asNumber(score)),
    onFailure
  )
  return { ...numbers, verdict: madeAlike(baseline, candidate) ? "identical" : numbers.verdict, warnings }
}

const incomparable = (reason: string): Comparison => Comparison.cases.Incomparable.make({ reason })

const sideOf = (report: Report, arm: string, name: string): Side => ({
  name,
  cells: Array.filter(report.cells, ({ armId }) => armId === arm)
})

/**
 * Compares two arms of a report by one score: `candidate` against `baseline`.
 *
 * The headline score decides, and the others explain it: of many scores, one
 * will differ by chance. The same goes for many arms, so choose the baseline
 * before looking.
 *
 * @since 0.0.5
 * @category comparing
 */
export const arms = <Arm extends string, Name extends string>(
  report: Report<Arm, Name>,
  baseline: NoInfer<Arm>,
  candidate: NoInfer<Arm>,
  score: NoInfer<Name>
): Comparison => {
  const missing = Array.findFirst([baseline, candidate], (arm) => !Array.contains(report.arms, arm))
  if (Option.isSome(missing)) {
    return incomparable(`Report ${report.name} has no arm ${missing.value}`)
  }
  return Option.match(Record.get(report.scores, score), {
    onNone: () => incomparable(`Report ${report.name} has no score ${score}`),
    onSome: ({ onFailure }) =>
      compare(sideOf(report, baseline, baseline), sideOf(report, candidate, candidate), score, onFailure)
  })
}

/**
 * Compares one arm in two reports of an eval, such as last week's and
 * today's, by one score. A case edited in between is left out. Scores whose
 * scorer changed are not compared.
 *
 * @since 0.0.5
 * @category comparing
 */
export const reports = <Arm extends string, Name extends string>(
  before: Report,
  after: Report<Arm, Name>,
  options: { readonly arm: NoInfer<Arm>; readonly score: NoInfer<Name> }
): Comparison => {
  const { arm, score } = options
  const missing = Array.findFirst([before, after], (report) => !Array.contains<string>(report.arms, arm))
  if (Option.isSome(missing)) {
    return incomparable(`Report ${missing.value.name} has no arm ${arm}`)
  }
  const infos = Option.all([Record.get(before.scores, score), Record.get(after.scores, score)])
  if (Option.isNone(infos)) {
    return incomparable(`One of the reports has no score ${score}`)
  }
  const [was, is] = infos.value
  if (was.source !== is.source) {
    return incomparable(`Score ${score} was made by another scorer, or another version of it`)
  }
  const sides = { baseline: sideOf(before, arm, "before"), candidate: sideOf(after, arm, "after") }
  const hashes = Record.fromIterableWith(sides.baseline.cells, ({ caseHash, caseId }) => [caseId, caseHash])
  const isEdited = ({ caseHash, caseId }: Cell) =>
    Option.exists(Record.get(hashes, caseId), (hash) => hash !== caseHash)
  const [same, edited] = Array.partition(sides.candidate.cells, (cell) =>
    isEdited(cell) ? Result.fail(cell) : Result.succeed(cell)
  )
  const editedIds = Array.map(edited, ({ caseId }) => caseId)
  const comparison = compare(
    {
      ...sides.baseline,
      cells: Array.filter(sides.baseline.cells, ({ caseId }) => !Array.contains(editedIds, caseId))
    },
    { ...sides.candidate, cells: same },
    score,
    is.onFailure
  )
  return {
    ...comparison,
    leftOut: Array.appendAll(
      comparison.leftOut,
      Array.map(edited, ({ caseId, trialId }) => ({ caseId, trialId, reason: "edited" as const }))
    )
  }
}

// -----------------------------------------------------------------------------
// Text
// -----------------------------------------------------------------------------

const verdicts: Readonly<Record<Numbers["verdict"], string>> = {
  higher: "The candidate scores higher.",
  lower: "The candidate scores lower.",
  unclear: "No difference found.",
  tooFewCases: `Too few cases differ to tell: the test needs ${FEWEST}.`,
  identical: "Both arms made the same calls, so there is nothing to compare."
}

const fixed = (value: number): string => value.toFixed(3)
const signed = (value: number): string => `${value < 0 ? "" : "+"}${fixed(value)}`

const formatFailures = (what: string, { baseline, candidate, pValue }: Failures): ReadonlyArray<string> =>
  baseline + candidate === 0
    ? []
    : [
        `${what}: ${baseline} of the baseline's and ${candidate} of the candidate's${Option.match(pValue, {
          onNone: () => "",
          onSome: (value) => ` (p = ${value.toPrecision(2)})`
        })}.`
      ]

const formatIncomplete = ({
  failed,
  leftOut,
  unscored,
  warnings
}: Pick<Numbers, keyof typeof incomplete>): ReadonlyArray<string> => {
  const reasons = Record.collect(
    count(Array.map(leftOut, ({ reason }) => reason)),
    (reason, pairs) => `${pairs} ${reason}`
  )
  return [
    ...(Array.isReadonlyArrayNonEmpty(reasons) ? [`Incomplete, pairs left out: ${Array.join(reasons, ", ")}.`] : []),
    ...formatFailures("Failed", failed),
    ...formatFailures("Made but not scored", unscored),
    ...Array.map(warnings, (warning) => `Warning: ${warning}.`)
  ]
}

const formatNumbers = (numbers: Numbers): string =>
  Array.join(
    [
      verdicts[numbers.verdict],
      `Mean ${fixed(numbers.baseline)} to ${fixed(numbers.candidate)}, a difference of ${signed(numbers.difference)}${Option.match(
        numbers.interval,
        { onNone: () => "", onSome: ({ high, low }) => ` (95% interval ${signed(low)} to ${signed(high)})` }
      )}.`,
      `Cases: ${numbers.higher} higher, ${numbers.lower} lower, ${numbers.tied} tied, from ${numbers.pairs} pairs.`,
      ...Option.toArray(
        Option.map(
          Option.all({ detectable: numbers.detectable, pValue: numbers.pValue }),
          ({ detectable, pValue }) =>
            `p = ${pValue.toPrecision(2)}. A difference of ${fixed(detectable)} had an 80% chance of being found.`
        )
      ),
      ...formatIncomplete(numbers)
    ],
    "\n"
  )

const formatCounts = (counts: Readonly<Record<string, number>>): string =>
  Array.join(
    Record.collect(counts, (label, times) => `${label} ${times}`),
    ", "
  )

const formatLabels = (labels: Labels): string =>
  Array.join(
    [
      `Baseline: ${formatCounts(labels.baseline)}`,
      `Candidate: ${formatCounts(labels.candidate)}`,
      ...formatIncomplete(labels)
    ],
    "\n"
  )

/**
 * A comparison as text to print, a fact on each line.
 *
 * @since 0.0.5
 * @category formatting
 */
export const format = (comparison: Comparison): string =>
  Comparison.match(comparison, {
    Numbers: (numbers) => formatNumbers(numbers),
    Labels: (labels) => formatLabels(labels),
    Incomparable: ({ reason }) => `Not compared: ${reason}.`
  })
