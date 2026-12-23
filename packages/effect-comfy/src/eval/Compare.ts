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
 * One cell's score, for `scores`: a number, or why there is none.
 *
 * @since 0.0.5
 * @category models
 */
export interface Scored {
  readonly caseId: string
  readonly trialId: string
  readonly score: number | "failed" | "skipped"
}

/**
 * A pair that was not compared, and why: a cell or its score failed, only one
 * arm skipped the score, one arm has no such cell, or the case was edited
 * between the two reports.
 *
 * @since 0.0.5
 * @category models
 */
export const LeftOut = Schema.Struct({
  caseId: Schema.String,
  trialId: Schema.String,
  reason: Schema.Literals(["failed", "skipped", "missing", "edited"])
})

/**
 * @since 0.0.5
 * @category models
 */
export type LeftOut = typeof LeftOut.Type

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
 * - `leftOut` lists the pairs not compared. When it is not empty the
 *   comparison is incomplete: read `failed` beside it.
 * - `failed` counts each arm's failed scores, and `pValue` compares how often
 *   they fail, when enough cases differ in that.
 * - `warnings` says what else to know before believing it.
 *
 * `Labels`, for a score that is a label, counts each arm's: there is no
 * difference to test.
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
    leftOut: Schema.Array(LeftOut),
    failed: Schema.Struct({ baseline: Schema.Int, candidate: Schema.Int, pValue: Schema.Option(Schema.Finite) }),
    warnings: Schema.Array(Schema.String)
  },
  Labels: {
    baseline: Schema.Record(Schema.String, Schema.Int),
    candidate: Schema.Record(Schema.String, Schema.Int)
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

type Outcome = Option.Option<Scored["score"]>

interface Pair {
  readonly caseId: string
  readonly trialId: string
  readonly baseline: Outcome
  readonly candidate: Outcome
}

// The scores by case, then by trial.
type Table = Readonly<Record<string, Readonly<Record<string, Scored["score"]>>>>

const tableOf = (scored: ReadonlyArray<Scored>): Table =>
  Record.map(
    Array.groupBy(scored, ({ caseId }) => caseId),
    (ofCase) => Record.fromIterableWith(ofCase, ({ score, trialId }) => [trialId, score])
  )

const keysOfEither = (
  a: Option.Option<Readonly<Record<string, unknown>>>,
  b: Option.Option<Readonly<Record<string, unknown>>>
): ReadonlyArray<string> => Array.dedupe(Array.flatMap(Array.getSomes([a, b]), (table) => Record.keys(table)))

const pairsOf = (baseline: Table, candidate: Table): ReadonlyArray<Pair> =>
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

const either = (pair: Pair, is: (outcome: Outcome) => boolean): boolean => is(pair.baseline) || is(pair.candidate)

const failed = (outcome: Outcome): boolean => Option.contains(outcome, "failed")
const skipped = (outcome: Outcome): boolean => Option.contains(outcome, "skipped")

// Differences this small are rounding, not a case that went one way.
const isTie = (difference: number): boolean => Math.abs(difference) < 1e-9

/**
 * Compares two arms' scores, for a program with cells of its own rather than
 * a `Report`. `onFailure` is the score of a cell that failed; left out, its
 * pair is not compared.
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
  const worth = (outcome: Outcome): Option.Option<number> =>
    Option.filter(
      Option.map(outcome, (score) => (score === "failed" ? (options?.onFailure ?? score) : score)),
      (score) => Predicate.isNumber(score)
    )
  const pairs = Array.filter(
    pairsOf(tableOf(baseline), tableOf(candidate)),
    (pair) => !(skipped(pair.baseline) && skipped(pair.candidate))
  )
  const [compared, leftOut] = Array.partition(pairs, (pair) =>
    Result.fromOption(
      Option.map(Option.all({ baseline: worth(pair.baseline), candidate: worth(pair.candidate) }), (both) => ({
        caseId: pair.caseId,
        ...both
      })),
      (): LeftOut => ({
        caseId: pair.caseId,
        trialId: pair.trialId,
        // Missing first: a failed cell that the other arm has no match for is left out whatever a failure is worth.
        reason: either(pair, (outcome) => Option.isNone(outcome))
          ? "missing"
          : either(pair, (outcome) => failed(outcome))
            ? "failed"
            : "skipped"
      })
    )
  )
  const differences = byCase(compared, (pair) => pair.candidate - pair.baseline)
  const difference = mean(differences)
  const tested = signFlip(differences)
  // How much more often the candidate failed, for each case both arms tried.
  const failures = signFlip(
    byCase(
      Array.filter(pairs, (pair) => !either(pair, (outcome) => Option.isNone(outcome))),
      (pair) => (failed(pair.candidate) ? 1 : 0) - (failed(pair.baseline) ? 1 : 0)
    )
  )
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
    leftOut,
    failed: {
      baseline: Array.countBy(pairs, (pair) => failed(pair.baseline)),
      candidate: Array.countBy(pairs, (pair) => failed(pair.candidate)),
      pValue: Option.map(failures, ({ pValue }) => pValue)
    },
    warnings: []
  })
}

// -----------------------------------------------------------------------------
// Reports
// -----------------------------------------------------------------------------

interface Side {
  readonly name: string
  readonly cells: ReadonlyArray<Cell>
}

const scoreOf = (cell: Cell, name: string): Score =>
  Option.getOrElse(Record.get(cell.scores, name), () =>
    Score.cases.Failed.make({ error: cell.error ?? `The cell has no score ${name}` })
  )

const asNumber = (score: Score): Scored["score"] =>
  Score.match(score, {
    Number: ({ value }) => value,
    Boolean: ({ value }) => (value ? 1 : 0),
    Label: () => "skipped" as const,
    Skipped: () => "skipped" as const,
    Failed: () => "failed" as const
  })

const labelsOf = (side: Side, name: string): ReadonlyArray<string> =>
  Array.getSomes(
    Array.map(side.cells, (cell) => {
      const score = scoreOf(cell, name)
      return Score.guards.Label(score) ? Option.some(score.value) : Option.none()
    })
  )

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
  const labels = { baseline: labelsOf(baseline, name), candidate: labelsOf(candidate, name) }
  if (Array.isReadonlyArrayNonEmpty(Array.appendAll(labels.baseline, labels.candidate))) {
    return Comparison.cases.Labels.make({ baseline: count(labels.baseline), candidate: count(labels.candidate) })
  }
  const scored = ({ cells }: Side) =>
    Array.map(cells, (cell) => ({
      caseId: cell.caseId,
      trialId: cell.trialId,
      score: asNumber(scoreOf(cell, name))
    }))
  const compared = scores(scored(baseline), scored(candidate), { onFailure })
  return {
    ...compared,
    verdict: madeAlike(baseline, candidate) ? "identical" : compared.verdict,
    warnings: [...repeats(baseline), ...repeats(candidate), ...madeUnlike(baseline, candidate)]
  }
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
  return Comparison.guards.Numbers(comparison)
    ? {
        ...comparison,
        leftOut: Array.appendAll(
          comparison.leftOut,
          Array.map(edited, ({ caseId, trialId }) => ({ caseId, trialId, reason: "edited" as const }))
        )
      }
    : comparison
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

const formatNumbers = (numbers: Numbers): string => {
  const reasons = Record.collect(
    count(Array.map(numbers.leftOut, ({ reason }) => reason)),
    (reason, pairs) => `${pairs} ${reason}`
  )
  const { failed: failures } = numbers
  return Array.join(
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
      ...(Array.isReadonlyArrayNonEmpty(reasons) ? [`Incomplete, pairs left out: ${Array.join(reasons, ", ")}.`] : []),
      ...(failures.baseline + failures.candidate > 0
        ? [
            `Failed: ${failures.baseline} of the baseline's and ${failures.candidate} of the candidate's${Option.match(
              failures.pValue,
              { onNone: () => "", onSome: (pValue) => ` (p = ${pValue.toPrecision(2)})` }
            )}.`
          ]
        : []),
      ...Array.map(numbers.warnings, (warning) => `Warning: ${warning}.`)
    ],
    "\n"
  )
}

const formatCounts = (counts: Readonly<Record<string, number>>): string =>
  Array.join(
    Record.collect(counts, (label, times) => `${label} ${times}`),
    ", "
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
    Labels: ({ baseline, candidate }) => `Baseline: ${formatCounts(baseline)}\nCandidate: ${formatCounts(candidate)}`,
    Incomparable: ({ reason }) => `Not compared: ${reason}.`
  })
