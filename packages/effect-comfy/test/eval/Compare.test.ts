import { assert, describe, it } from "@effect/vitest"
import { Array, DateTime, Option, Record } from "effect"
import { Compare, Report, type Step } from "../../src/eval/index.ts"

const { Score } = Report

// One arm's scores, a list of trials for each case.
const arm = (cases: Readonly<Record<string, ReadonlyArray<Compare.Scored["score"]>>>): ReadonlyArray<Compare.Scored> =>
  Array.flatten(
    Record.collect(cases, (caseId, trials) =>
      Array.map(trials, (score, index) => ({ caseId, trialId: `${index + 1}`, score }))
    )
  )

const cases = Array.makeBy(6, (index) => `c${index}`)

const same = (count: number, trials: ReadonlyArray<Compare.Scored["score"]>) =>
  arm(Record.fromEntries(Array.makeBy(count, (index) => [`c${index}`, trials])))

// Cases that were all 0, against these scores.
const fromZero = (scores: ReadonlyArray<number>) =>
  Compare.scores(
    same(scores.length, [0]),
    arm(Record.fromEntries(Array.map(scores, (score, index) => [`c${index}`, [score]])))
  )

describe("Compare.scores", () => {
  it("averages within a case first, so that a case with more trials counts no more", () => {
    const { difference, higher, lower, pairs } = Compare.scores(
      arm({ a: [0, 0, 0, 0], b: [1] }),
      arm({ a: [1, 1, 1, 1], b: [0.5] })
    )
    assert.deepStrictEqual({ difference, higher, lower, pairs }, { difference: 0.25, higher: 1, lower: 1, pairs: 5 })
  })

  it("does not take ten trials of a case for ten cases", () => {
    const five = Compare.scores(
      same(
        5,
        Array.makeBy(10, () => 0)
      ),
      same(
        5,
        Array.makeBy(10, () => 1)
      )
    )
    assert.strictEqual(five.verdict, "tooFewCases")
    assert.isTrue(Option.isNone(five.interval))
    const six = Compare.scores(same(6, [0]), same(6, [1]))
    assert.strictEqual(six.verdict, "higher")
    assert.deepStrictEqual(six.pValue, Option.some(2 / 64))
    assert.strictEqual(Compare.scores(same(6, [1]), same(6, [0])).verdict, "lower")
  })

  it("leaves out pairs without two scores, and says why", () => {
    const { baseline, failed, leftOut, pairs } = Compare.scores(
      arm({ a: [1, "failed"], b: [1, "skipped"], c: ["skipped"], d: [1] }),
      arm({ a: [1, 1], b: ["skipped", "failed"], c: ["skipped"], e: [1] })
    )
    assert.deepStrictEqual(leftOut, [
      { caseId: "a", trialId: "2", reason: "failed" },
      { caseId: "b", trialId: "1", reason: "skipped" },
      { caseId: "b", trialId: "2", reason: "failed" },
      { caseId: "d", trialId: "1", reason: "missing" },
      { caseId: "e", trialId: "1", reason: "missing" }
    ])
    assert.deepStrictEqual([pairs, baseline, failed.baseline, failed.candidate], [1, 1, 1, 1])
  })

  it("takes a failure for what the score says it is worth", () => {
    const { difference, failed, leftOut } = Compare.scores(arm({ a: [1], b: [1] }), arm({ a: ["failed"], b: [1] }), {
      onFailure: 0
    })
    assert.deepStrictEqual([difference, leftOut, failed.candidate], [-0.5, [], 1])
  })

  it("calls a failed cell that the other arm has no match for missing, whatever a failure is worth", () => {
    const { leftOut, pairs } = Compare.scores(arm({ a: [1] }), arm({ a: ["failed"], b: ["failed"] }), { onFailure: 0 })
    assert.deepStrictEqual(leftOut, [{ caseId: "b", trialId: "1", reason: "missing" }])
    assert.strictEqual(pairs, 1)
  })

  it("compares how often each arm fails", () => {
    const { failed, verdict } = Compare.scores(same(8, [1, 1]), same(8, [1, "failed"]))
    assert.strictEqual(verdict, "tooFewCases")
    assert.deepStrictEqual(failed, { baseline: 0, candidate: 8, pValue: Option.some(2 / 256) })
  })

  it("takes scores that only add up in another order for ties", () => {
    const { difference, higher, lower, tied, verdict } = Compare.scores(same(8, [0, 0.2, 0.9]), same(8, [0.2, 0.9, 0]))
    assert.deepStrictEqual(
      { difference, higher, lower, tied, verdict },
      { difference: 0, higher: 0, lower: 0, tied: 8, verdict: "tooFewCases" }
    )
    // The larger the scores, the larger the rounding, and small ones may still differ.
    assert.strictEqual(Compare.scores(same(8, [0, 2e8 / 7, 9e8 / 7]), same(8, [2e8 / 7, 9e8 / 7, 0])).tied, 8)
    assert.strictEqual(Compare.scores(same(8, [1e-11]), same(8, [2e-11])).verdict, "higher")
  })

  it("says when an interval is rough, for cases that differ by few amounts", () => {
    const one = fromZero([1, 1, 1, 1, 1, 1, 1, 1])
    assert.isTrue(Option.isNone(one.interval) && Option.isNone(one.detectable))
    // Were 31% of cases to differ otherwise, all 8 would still agree 5 times in 100.
    assert.deepStrictEqual(one.warnings, [
      "every case differs by the same amount, so there is no interval: up to 31% of others may differ otherwise"
    ])
    const two = fromZero([1, 1, 1, 1, 1, 1, 1, 0])
    assert.isTrue(Option.isSome(two.interval))
    assert.deepStrictEqual(two.warnings, [
      "the cases differ by only 2 amounts, so the interval is rough and may be too narrow"
    ])
    assert.deepStrictEqual(fromZero([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]).warnings, [])
  })

  it("never gives a cell that was not scored what a failed one is worth", () => {
    const { failed, leftOut, pairs, unscored, verdict } = Compare.scores(same(8, [0.9]), same(8, ["unscored"]), {
      onFailure: 0
    })
    assert.deepStrictEqual([verdict, pairs, failed.candidate], ["tooFewCases", 0, 0])
    assert.deepStrictEqual(unscored, { baseline: 0, candidate: 8, pValue: Option.some(2 / 256) })
    assert.deepStrictEqual(Array.dedupe(Array.map(leftOut, ({ reason }) => reason)), ["unscored"])
  })

  it("leaves out a trial that has several scores, rather than take the last", () => {
    const four = (scores: ReadonlyArray<number>) =>
      Array.flatMap(cases, (caseId) => Array.map(scores, (score) => ({ caseId, trialId: "1", score })))
    const { leftOut, pairs, verdict } = Compare.scores(four([0, 0, 0, 1]), four([1, 1, 1, 0]))
    assert.deepStrictEqual([verdict, pairs], ["tooFewCases", 0])
    assert.deepStrictEqual(
      leftOut,
      Array.map(cases, (caseId) => ({ caseId, trialId: "1", reason: "repeated" }))
    )
  })

  it("takes a score that is no number for a cell that was not scored", () => {
    const { leftOut, unscored } = Compare.scores(arm({ a: [Number.NaN], b: [1] }), arm({ a: [1], b: [Infinity] }), {
      onFailure: 0
    })
    assert.deepStrictEqual(leftOut, [
      { caseId: "a", trialId: "1", reason: "unscored" },
      { caseId: "b", trialId: "1", reason: "unscored" }
    ])
    assert.deepStrictEqual([unscored.baseline, unscored.candidate], [1, 1])
  })
})

const madeAt = DateTime.makeUnsafe("2026-12-23T00:00:00Z")

const step = (key: string, notes: Step.StepCall["notes"] = {}) => ({
  step: "render",
  key,
  kept: false,
  madeAt,
  millis: 1,
  notes
})

const cell = (options: Partial<Report.Cell> & { readonly armId: string }): Report.Cell => ({
  caseId: "a",
  caseHash: "1",
  trialId: "1",
  scores: {},
  artifacts: [],
  steps: [],
  scorerSteps: [],
  ...options
})

const report = (cells: ReadonlyArray<Report.Cell>, source = "") => ({
  name: "test",
  madeAt,
  arms: ["old", "new"] as const,
  scores: { good: { source }, kind: { source }, words: { source, onFailure: 0 } },
  cells
})

const label = (value: string) => ({ kind: Score.cases.Label.make({ value }) })
const number = (value: number) => ({ good: Score.cases.Number.make({ value }) })

describe("Compare.arms", () => {
  it("reads numbers, yes and no, and cells that failed", () => {
    const cells = Array.flatMap(cases, (caseId) => [
      cell({ caseId, armId: "old", scores: { good: Score.cases.Boolean.make({ value: false }) } }),
      cell({ caseId, armId: "new", scores: { good: Score.cases.Boolean.make({ value: true }) } }),
      cell({ caseId, trialId: "2", armId: "old", scores: { good: Score.cases.Boolean.make({ value: true }) } }),
      cell({ caseId, trialId: "2", armId: "new", error: "Out of memory" })
    ])
    const good = Compare.arms(report(cells), "old", "new", "good")
    assert.isTrue(Compare.Comparison.guards.Numbers(good) && good.verdict === "higher" && good.leftOut.length === 6)
    assert.strictEqual(
      Compare.format(good),
      `The candidate scores higher.
Mean 0.000 to 1.000, a difference of +1.000.
Cases: 6 higher, 0 lower, 0 tied, from 6 pairs.
p = 0.031.
Incomplete, pairs left out: 6 failed.
Failed: 0 of the baseline's and 6 of the candidate's (p = 0.031).
Warning: every case differs by the same amount, so there is no interval: up to 39% of others may differ otherwise.`
    )
  })

  it("counts labels in pairs, and says which it left out", () => {
    const cells = Array.flatMap(Array.range(0, 7), (index) => [
      cell({ caseId: `c${index}`, armId: "old", scores: label("photo") }),
      index < 6
        ? cell({ caseId: `c${index}`, armId: "new", error: "Out of memory" })
        : cell({ caseId: `c${index}`, armId: "new", scores: label("drawing") })
    ])
    const kind = Compare.arms(report(cells), "old", "new", "kind")
    assert.deepStrictEqual(
      kind,
      Compare.Comparison.cases.Labels.make({
        baseline: { photo: 2 },
        candidate: { drawing: 2 },
        leftOut: Array.map(cases, (caseId) => ({ caseId, trialId: "1", reason: "failed" })),
        failed: { baseline: 0, candidate: 6, pValue: Option.some(2 / 64) },
        unscored: { baseline: 0, candidate: 0, pValue: Option.none() },
        warnings: []
      })
    )
    assert.strictEqual(
      Compare.format(kind),
      `Baseline: photo 2
Candidate: drawing 2
Incomplete, pairs left out: 6 failed.
Failed: 0 of the baseline's and 6 of the candidate's (p = 0.031).`
    )
  })

  it("does not charge an arm for a judge that failed", () => {
    const cells = Array.flatMap(cases, (caseId) => [
      cell({ caseId, armId: "old", scores: { words: Score.cases.Number.make({ value: 0.9 }) } }),
      cell({ caseId, armId: "new", scores: { words: Score.cases.Failed.make({ error: "429 Too Many Requests" }) } })
    ])
    assert.strictEqual(
      Compare.format(Compare.arms(report(cells), "old", "new", "words")),
      `Too few cases differ to tell: the test needs 6.
Mean 0.000 to 0.000, a difference of +0.000.
Cases: 0 higher, 0 lower, 0 tied, from 0 pairs.
Incomplete, pairs left out: 6 unscored.
Made but not scored: 0 of the baseline's and 6 of the candidate's (p = 0.031).`
    )
  })

  it("says when both arms made the same calls, whatever their scorers called", () => {
    const words = { words: Score.cases.Number.make({ value: 3 }) }
    const cells = Array.flatMap(cases, (caseId) => [
      cell({ caseId, armId: "new", scores: words, steps: [step(caseId)], scorerSteps: [step("judged")] }),
      cell({ caseId, armId: "old", scores: words, steps: [step(caseId)] })
    ])
    const alike = Compare.arms(report(cells), "old", "new", "words")
    assert.isTrue(Compare.Comparison.guards.Numbers(alike) && alike.verdict === "identical")
  })

  it("does not call arms identical when some of what they called failed", () => {
    // Both write, and the new arm's next step always fails, which its calls do not show.
    const cells = Array.flatMap(cases, (caseId) =>
      Array.flatMap(["1", "2"], (trialId) => [
        cell({
          caseId,
          trialId,
          armId: "old",
          steps: [step(caseId)],
          scores: { words: Score.cases.Number.make({ value: 0.5 }) }
        }),
        cell({ caseId, trialId, armId: "new", steps: [step(caseId)], error: "The model refused" })
      ])
    )
    const words = Compare.arms(report(cells), "old", "new", "words")
    assert.isTrue(Compare.Comparison.guards.Numbers(words) && words.verdict === "lower")
    const good = Compare.arms(report(cells), "old", "new", "good")
    assert.isTrue(Compare.Comparison.guards.Numbers(good) && good.verdict === "tooFewCases")
    // Nor are the trials of the new arm one result.
    assert.notInclude(Compare.format(words), "new made one result")
  })

  it("does not call arms identical when their scores differ", () => {
    const cells = Array.flatMap(cases, (caseId, index) => [
      cell({ caseId, armId: "old", steps: [step(caseId)], scores: number(0.5) }),
      cell({ caseId, armId: "new", steps: [step(caseId)], scores: number(0.8 + index / 100) })
    ])
    const good = Compare.arms(report(cells), "old", "new", "good")
    assert.deepStrictEqual(Compare.Comparison.guards.Numbers(good) && [good.verdict, good.warnings], [
      "higher",
      ["both arms made the same calls, so what differs comes from outside their steps"]
    ])
  })

  it("does not tell arms apart by the calls made inside a step, which one that is read back does not make", () => {
    const cells = Array.flatMap(cases, (caseId) => [
      cell({ caseId, armId: "old", steps: [{ ...step("inner"), within: caseId }, step(caseId)], scores: number(1) }),
      cell({ caseId, armId: "new", steps: [step(caseId)], scores: number(1) })
    ])
    const alike = Compare.arms(report(cells), "old", "new", "good")
    assert.isTrue(Compare.Comparison.guards.Numbers(alike) && alike.verdict === "identical")
  })

  it("warns that a score is not the headline", () => {
    const cells = Array.flatMap(cases, (caseId, index) => [
      cell({ caseId, armId: "old", scores: number(0.5) }),
      cell({ caseId, armId: "new", scores: number(0.8 + index / 100) })
    ])
    const warned = (headline: "good" | "words") => {
      const good = Compare.arms({ ...report(cells), headline }, "old", "new", "good")
      return Compare.Comparison.guards.Numbers(good) && good.warnings
    }
    assert.deepStrictEqual(warned("good"), [])
    assert.deepStrictEqual(warned("words"), [
      "good is not the headline score, words: of many scores, one differs by chance"
    ])
  })

  it("warns of trials that were one result, and of arms made by different servers", () => {
    const cells = Array.flatMap(["1", "2"], (trialId) => [
      cell({ armId: "old", trialId, steps: [step("x", { comfyui: "0.46.0", cost: 0.1 })] }),
      cell({ armId: "new", trialId, steps: [step(trialId, { comfyui: "0.47.0", cost: 0.2 })] })
    ])
    const compared = Compare.arms(report(cells), "old", "new", "good")
    assert.deepStrictEqual(Compare.Comparison.guards.Numbers(compared) && compared.warnings, [
      "old made one result for every trial in 1 of 1 cases: is the trial in a step's payload?",
      "render: comfyui was 0.46.0 for old and 0.47.0 for new"
    ])
  })

  it("compares nothing for a name the report does not have", () => {
    const read: Report.Report = report([])
    assert.strictEqual(
      Compare.format(Compare.arms(read, "older", "new", "good")),
      "Not compared: Report test has no arm older."
    )
    assert.strictEqual(
      Compare.format(Compare.arms(read, "old", "new", "great")),
      "Not compared: Report test has no score great."
    )
  })
})

const scored = (value: number, caseHash = "1") =>
  Array.map(cases, (caseId, index) =>
    cell({
      caseId,
      caseHash: index === 0 ? caseHash : "1",
      armId: "new",
      scores: { good: Score.cases.Number.make({ value }) }
    })
  )

// Eight cases with a label, the first three of which have another hash.
const labelled = (caseHash: string) =>
  report(
    Array.makeBy(8, (index) =>
      cell({ caseId: `c${index}`, caseHash: index < 3 ? caseHash : "1", armId: "new", scores: label("photo") })
    )
  )

// One call for each case, made on this day of December.
const madeOn = (day: string, value: number) =>
  report(
    Array.map(cases, (caseId, index) =>
      cell({
        caseId,
        armId: "new",
        steps: [{ ...step(caseId), madeAt: DateTime.makeUnsafe(`2026-12-${day}T00:00:00Z`) }],
        scores: number(value * (1 + index / 10))
      })
    )
  )

const judgedBy = (model: string) =>
  report(
    Array.map(cases, (caseId) =>
      cell({ caseId, armId: "new", scores: number(1), scorerSteps: [step(caseId, { model, inputTokens: 900 })] })
    )
  )

describe("Compare.reports", () => {
  const good = { arm: "new", score: "good" } as const

  it("compares an arm with itself, leaving out a case that was edited", () => {
    const whole = Compare.reports(report(scored(0)), report(scored(1)), good)
    assert.isTrue(Compare.Comparison.guards.Numbers(whole) && whole.verdict === "higher")
    const edited = Compare.reports(report(scored(0)), report(scored(1, "2")), good)
    assert.deepStrictEqual(Compare.Comparison.guards.Numbers(edited) && [edited.verdict, edited.leftOut], [
      "tooFewCases",
      [{ caseId: "c0", trialId: "1", reason: "edited" }]
    ])
  })

  it("leaves an edited case out of labels too, and says so", () => {
    assert.strictEqual(
      Compare.format(Compare.reports(labelled("1"), labelled("2"), { arm: "new", score: "kind" })),
      "Baseline: photo 5\nCandidate: photo 5\nIncomplete, pairs left out: 3 edited."
    )
  })

  it("does not call two results of one call identical, which two stores can hold", () => {
    const drifted = Compare.reports(madeOn("01", 0.5), madeOn("08", 0.8), good)
    assert.deepStrictEqual(Compare.Comparison.guards.Numbers(drifted) && [drifted.verdict, drifted.warnings], [
      "higher",
      []
    ])
    const again = Compare.reports(madeOn("01", 0.5), madeOn("01", 0.5), good)
    assert.isTrue(Compare.Comparison.guards.Numbers(again) && again.verdict === "identical")
  })

  it("warns when a judge's name was answered by another version of its model", () => {
    const judged = Compare.reports(judgedBy("judge-2026-06"), judgedBy("judge-2026-12"), good)
    assert.deepStrictEqual(Compare.Comparison.guards.Numbers(judged) && judged.warnings, [
      "render: model was judge-2026-06 for before and judge-2026-12 for after"
    ])
  })

  it("does not compare scores of two scorers", () => {
    const changed = Compare.reports(report(scored(0)), report(scored(1), "another judge"), good)
    assert.isTrue(Compare.Comparison.guards.Incomparable(changed))
  })
})
