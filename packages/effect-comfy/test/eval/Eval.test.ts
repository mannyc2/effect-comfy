import { assert, describe, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  Formatter,
  Latch,
  Layer,
  Option,
  Order,
  Record,
  Ref,
  Schema,
  Stream,
  String
} from "effect"
import { Decision, DecisionModel, Model } from "effect/ai"
import { KeyValueStore } from "effect/persistence"
import { Artifact, ComfyEval, Compare, Eval, EvalError, Report, Scorer, Step } from "../../src/eval/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { newRun } from "./runs.ts"

const { Score } = Report

const cases = Array.makeBy(6, (index) => ({ id: `c${index}`, request: `a cat ${index}` }))
const trials = [
  { id: "1", seed: 1 },
  { id: "2", seed: 2 }
]

const said = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.match(exit, { onFailure: (cause) => Cause.pretty(cause), onSuccess: () => "" })

/** How often the judge was asked. */
class Asked extends Context.Service<Asked, Ref.Ref<number>>()("effect-comfy/test/eval/Eval/Asked") {}

// A judge that likes the workflows of `v9`, and refuses `style` for the case `c0`.
const judgeNamed = (name: string) =>
  Model.make(
    "fake",
    name,
    Layer.effect(
      DecisionModel.DecisionModel,
      Effect.flatMap(Asked, (asked) =>
        DecisionModel.make({
          supportsImages: true,
          decide: ({ state }) =>
            Effect.map(
              Ref.update(asked, (n) => n + 1),
              (): DecisionModel.ProviderResponse => ({
                answers: {
                  adherence: {
                    _tag: "Probability",
                    probability: String.includes(Formatter.formatJson(state), "short") ? 0.9 : 0.4
                  },
                  style: String.includes(Formatter.formatJson(state), "cat 0")
                    ? { _tag: "Refusal" }
                    : { _tag: "Classify", label: "photo", probabilities: { photo: 0.8, drawing: 0.2 } },
                  sharp: { _tag: "Rate", rating: 1, probabilities: { low: 0, middle: 1, high: 0 } }
                },
                usage: { inputTokens: undefined, outputTokens: undefined },
                modelId: `${name}-2026`
              })
            )
        })
      )
    )
  )

const rubric = Decision.make({
  input: Schema.Struct({ request: Schema.String, text: Schema.String, image: Artifact.Image }),
  decisions: {
    adherence: Decision.probability({ instructions: "The image shows everything the request asks for" }),
    style: Decision.classify({ instructions: "Which is it?", criteria: { photo: null, drawing: null } }),
    sharp: Decision.rate({ instructions: "How sharp is it?", criteria: ["low", "middle", "high"] })
  }
})
const judge = Scorer.decision(rubric, { model: judgeNamed("judge-1") })

// Which texts were written, by calls of the writer.
class Written extends Context.Service<Written, Ref.Ref<number>>()("effect-comfy/test/eval/Eval/Written") {}

const write = Step.make("write", {
  version: 1,
  payload: { style: Schema.String, request: Schema.String },
  success: Schema.Struct({ positive: Schema.String }),
  run: Effect.fnUntraced(function* ({ request, style }) {
    yield* Ref.update(yield* Written, (n) => n + 1)
    return { positive: `${style} ${request}` }
  })
})

const writers = Eval.make({
  name: "writers",
  cases,
  arms: { v8: { style: "long" }, v9: { style: "short" } },
  trials,
  run: Effect.fnUntraced(function* (cell) {
    const { positive } = yield* write({ style: cell.arm.style, request: cell.case.request })
    const image = yield* ComfyEval.image(
      yield* ComfyEval.render({
        ...Samples.txt2img,
        "6": { class_type: "CLIPTextEncode", inputs: { text: positive, clip: ["4", 1] } },
        "3": { class_type: "KSampler", inputs: { seed: cell.trial.seed } }
      })
    )
    return { positive, image }
  })
})

const judged = [
  Scorer.make(
    "words",
    (cell: { readonly output: { readonly positive: string } }) => String.split(cell.output.positive, " ").length
  ),
  Scorer.mapInput(
    judge,
    (cell: {
      readonly case: { readonly request: string }
      readonly output: { readonly positive: string; readonly image: Artifact.Artifact }
    }) => ({ request: cell.case.request, text: cell.output.positive, image: cell.output.image })
  )
] as const

const Services = Layer.mergeAll(
  FakeComfy.layerClientWith({ onPrompt: () => Effect.succeed(FakeComfy.Outcome.cases.Default.make({})) }),
  KeyValueStore.layerMemory,
  Layer.effect(Asked, Ref.make(0)),
  Layer.effect(Written, Ref.make(0))
)

const counts = Effect.gen(function* () {
  const fake = yield* FakeComfy.Fake
  return {
    texts: yield* Ref.get(yield* Written),
    renders: (yield* fake.submittedWorkflows).length,
    questions: yield* Ref.get(yield* Asked)
  }
})

describe("Eval.run", () => {
  layer(Services, { buildPerTest: true })((it) => {
    it.effect("runs every cell, scores it, and finds which writer is better", () =>
      Effect.gen(function* () {
        const { cells, report } = yield* newRun(Eval.run(writers, { headline: "adherence", scorers: judged }))
        assert.strictEqual(cells.length, 24)
        assert.deepStrictEqual(
          Array.map(Array.take(cells, 3), ({ armId, case: { id }, trial }) => [id, trial.id, armId]),
          [
            ["c0", "1", "v8"],
            ["c0", "1", "v9"],
            ["c0", "2", "v8"]
          ]
        )
        // Both trials of a case share a text, since the trial is not in the writer's payload.
        // The fake gives one picture for all, so the judge is asked once for each text: 10, and
        // for all 4 cells of `c0`, since it left a question of theirs unanswered.
        assert.deepStrictEqual(yield* counts, { texts: 12, renders: 24, questions: 14 })

        const [cell] = Array.drop(report.cells, 4)
        assert.deepStrictEqual(cell?.scores, {
          words: Score.cases.Number.make({ value: 4 }),
          adherence: Score.cases.Number.make({ value: 0.4 }),
          style: Score.cases.Label.make({ value: "photo" }),
          sharp: Score.cases.Number.make({ value: 0.5, note: "middle" })
        })
        assert.deepStrictEqual(
          Array.map(cell?.steps ?? [], ({ step }) => step),
          ["write", "comfy-render"]
        )
        assert.strictEqual(cell?.artifacts[0]?.mediaType, "image/png")

        const adherence = Compare.arms(report, "v8", "v9", "adherence")
        assert.isTrue(Compare.Comparison.guards.Numbers(adherence) && adherence.verdict === "higher")
        const style = Compare.arms(report, "v8", "v9", "style")
        assert.deepStrictEqual(
          style,
          Compare.Comparison.cases.Labels.make({ baseline: { photo: 10 }, candidate: { photo: 10 } })
        )
      })
    )

    it.effect("reads everything back the next time, but the answers it did not get", () =>
      Effect.gen(function* () {
        const run = newRun(Eval.run(writers, { scorers: judged }))
        const first = yield* run
        const before = yield* counts
        const second = yield* run
        assert.deepStrictEqual(second.report.cells[0]?.scores["style"], first.report.cells[0]?.scores["style"])
        assert.isTrue(Array.every(second.report.cells, ({ steps }) => Array.every(steps, ({ kept }) => kept)))
        // The 4 cells of `c0`, whose style the judge refused to say.
        assert.deepStrictEqual(yield* counts, { ...before, questions: before.questions + 4 })
      })
    )

    it.effect("scores again with another judge, and makes nothing again", () =>
      Effect.gen(function* () {
        const { report: before } = yield* newRun(Eval.run(writers, { scorers: judged }))
        const { questions, ...made } = yield* counts
        const other = Scorer.decision(rubric, { model: judgeNamed("judge-2") })
        const { report } = yield* newRun(
          Eval.run(writers, {
            scorers: [
              ...judged,
              Scorer.prefix(
                Scorer.mapInput(
                  other,
                  (cell: { readonly output: { readonly positive: string; readonly image: Artifact.Artifact } }) => ({
                    request: "",
                    text: cell.output.positive,
                    image: cell.output.image
                  })
                ),
                "second."
              )
            ]
          })
        )
        assert.deepStrictEqual(Array.sort(Record.keys(report.scores), Order.String), [
          "adherence",
          "second.adherence",
          "second.sharp",
          "second.style",
          "sharp",
          "style",
          "words"
        ])
        const { questions: after, ...madeAfter } = yield* counts
        assert.deepStrictEqual(madeAfter, made)
        assert.isAbove(after, questions)
        // The same judge's scores can be compared between the two reports; another judge's could not.
        assert.strictEqual(before.scores.adherence.source, report.scores.adherence.source)
        assert.notStrictEqual(report.scores.adherence.source, report.scores["second.adherence"].source)
      })
    )

    it.effect("writes a report that reads back as it was", () =>
      Effect.gen(function* () {
        const { report } = yield* newRun(Eval.run(writers, { headline: "words", scorers: judged }))
        const Json = Schema.fromJsonString(Schema.toCodecJson(Report.Report))
        const read = yield* Schema.decodeEffect(Json)(yield* Schema.encodeEffect(Json)(report))
        assert.deepStrictEqual(read, report)
      })
    )
  })

  layer(Eval.layerMemory, { buildPerTest: true })((it) => {
    const two = { cases: Array.take(cases, 2), trials: [{ id: "1" }], arms: { a: 1, b: 2 } }

    it.effect("reports a cell that fails, and a scorer that fails, and goes on", () =>
      Effect.gen(function* () {
        const { cells, report } = yield* Eval.run(
          Eval.make({
            name: "fails",
            ...two,
            run: (cell) => (cell.armId === "a" ? Effect.fail("no memory") : Effect.succeed(cell.arm))
          }),
          {
            scorers: [
              Scorer.make("good", () => true, { onFailure: 0 }),
              Scorer.make("bad", () => Effect.fail(new EvalError.NotOneImage({ nodes: {} }))),
              Scorer.make("odd", () => Number.NaN),
              Scorer.make("none", () => Scorer.skip("nothing to see"))
            ]
          }
        )
        const [failed, scored] = report.cells
        assert.deepStrictEqual([failed?.error, failed?.scores], ['"no memory"', {}])
        assert.isTrue(Option.isNone(cells[0]?.output ?? Option.some(0)))
        assert.deepStrictEqual(scored?.scores, {
          good: Score.cases.Boolean.make({ value: true }),
          bad: Score.cases.Failed.make({ error: "NotOneImage: Expected one image from the render: no node gave any" }),
          odd: Score.cases.Failed.make({ error: "The scorer gave NaN" }),
          none: Score.cases.Skipped.make({ reason: "nothing to see" })
        })
        const good = Compare.arms(report, "a", "b", "good")
        assert.isTrue(Compare.Comparison.guards.Numbers(good) && good.difference === 1 && good.failed.baseline === 2)
      })
    )

    it.effect("ends when the store fails, which says nothing of an arm", () =>
      Effect.gen(function* () {
        const broken = Eval.make({
          name: "broken",
          ...two,
          run: () => Artifact.get(new Artifact.Artifact({ hash: "gone", mediaType: "image/png", size: 1 }))
        })
        assert.instanceOf(yield* Effect.flip(Eval.run(broken, { scorers: [] })), EvalError.StoreError)
      })
    )

    it.effect("dies for two cases, or two scores, of one name", () =>
      Effect.gen(function* () {
        const twice = Eval.make({ name: "twice", ...two, cases: [{ id: "x" }, { id: "x" }], run: () => Effect.void })
        assert.include(said(yield* Effect.exit(Eval.run(twice, { scorers: [] }))), "Two cases are named x")
        const once = Eval.make({ name: "once", ...two, run: () => Effect.void })
        const same = Scorer.make("same", () => 1)
        assert.include(said(yield* Effect.exit(Eval.run(once, { scorers: [same, same] }))), "Two scores are named same")
      })
    )

    it.effect(
      "runs as many cells at once as it is told, and tells as each starts and ends, then gives the report",
      () =>
        Effect.gen(function* () {
          const running = yield* Ref.make(0)
          const most = yield* Ref.make(0)
          const gate = yield* Latch.make()
          const gated = Eval.make({
            name: "gated",
            ...two,
            run: Effect.fnUntraced(function* () {
              const now = yield* Ref.updateAndGet(running, (n) => n + 1)
              yield* Ref.update(most, (n) => Math.max(n, now))
              yield* gate.await
              yield* Ref.update(running, (n) => n - 1)
            })
          })
          const events = yield* Effect.forkChild(Stream.runCollect(Eval.stream(gated, { scorers: [], concurrency: 3 })))
          yield* Effect.repeat(Effect.yieldNow, { until: () => Effect.map(Ref.get(running), (n) => n === 3) })
          yield* gate.open
          const seen = yield* Fiber.join(events)
          assert.strictEqual(
            Array.countBy(seen, (event) => Eval.Event.$is("Started")(event)),
            4
          )
          assert.strictEqual(
            Array.countBy(seen, (event) => Eval.Event.$is("Ended")(event)),
            4
          )
          const last = Option.filter(Array.last(seen), (event) => Eval.Event.$is("Finished")(event))
          assert.deepStrictEqual(
            Option.map(last, ({ ran }) => Array.map(ran.report.cells, ({ armId, caseId }) => [caseId, armId])),
            Option.some([
              ["c0", "a"],
              ["c0", "b"],
              ["c1", "a"],
              ["c1", "b"]
            ])
          )
          assert.strictEqual(yield* Ref.get(most), 3)
        })
    )
  })
})
