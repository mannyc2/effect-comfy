/**
 * Prompt-skill benchmark on top of `effect-comfy/eval`:
 *
 * 1. **Stage 1 (text only, no GPU):** writes prompts and checks whether each
 *    rewritten text preserves every item in `idea.checks` without contradicting
 *    itself or inventing unrequested demographics/text.
 * 2. **Stage 2 (pictures, GPU):** renders two pictures per idea (fresh text
 *    per picture by default), scores each picture against `idea.checks` using
 *    a vision `DecisionModel` that NEVER sees the rewritten text, and measures
 *    trial-to-trial visual variety (`Sameness.compareVariety`).
 * 3. **Judge calibration:** checks a candidate `DecisionModel` against human
 *    yes/no answers before trusting its scores.
 *
 * Cache keys hash the actual instruction text (not `metadata.version`), so
 * bumping a skill's version number alone makes zero calls, and editing one line
 * reruns only that skill.
 */
import { Array, Effect, Layer, Number, Option, Record, Result, Schema, String } from "effect"
import { type AiError, Decision, type DecisionModel, LanguageModel, Model, type Skill } from "effect/ai"
import type { ComfyClient } from "effect-comfy"
import { Artifact, ComfyEval, Compare, Eval, type EvalError, Report, Scorer, Step } from "effect-comfy/eval"
import type { Idea } from "./Ideas.ts"
import { type ModelId, models } from "./Models.ts"
import * as Sameness from "./Sameness.ts"

/** A way to produce one prompt string for an idea and trial id. */
export type Way<R = never> = (
  idea: Idea,
  trialId: string
) => Effect.Effect<string, AiError.AiError | EvalError.StoreError, Step.StepCache | R>

/**
 * Cached prompt-writing step. Keyed by `instructions` (the words, not
 * `metadata.version`), `model`, `text` (trial key, or `"both"` when shared),
 * and `prompt`.
 */
export const writeStep = Step.make("write-prompt", {
  version: 1,
  payload: {
    instructions: Schema.String,
    model: Schema.String,
    text: Schema.String,
    prompt: Schema.String
  },
  success: Schema.String,
  run: ({ instructions, prompt }) =>
    LanguageModel.generateText({
      prompt: [
        { role: "system", content: instructions },
        { role: "user", content: prompt }
      ]
    }).pipe(
      Effect.retry({ times: 1, while: (error) => error.isRetryable }),
      Effect.tap(({ content, finishReason, usage }) => {
        const meta = Array.findFirst(content, (part) => part.type === "response-metadata")
        return Effect.all(
          [
            Step.annotate("model", Option.isSome(meta) ? (meta.value.modelId ?? "") : ""),
            Step.annotate("ended", finishReason),
            Step.annotate("inputTokens", usage.inputTokens.total ?? 0),
            Step.annotate("outputTokens", usage.outputTokens.total ?? 0)
          ],
          { concurrency: "unbounded" }
        )
      }),
      Effect.map(({ text }) => text)
    )
})

/** Wraps system instructions and a `LanguageModel` into a benchmark `Way`. */
export const written = <Provider, R>(
  instructions: string,
  model: Model.Model<Provider, LanguageModel.LanguageModel, R>,
  texts: "one text" | "one per picture" = "one per picture"
): Way<R> =>
  Effect.fnUntraced(
    function* ({ prompt }: Idea, trialId: string) {
      return yield* writeStep({
        instructions,
        prompt,
        model: yield* Model.ModelName,
        text: texts === "one text" ? "both" : trialId
      })
    },
    (effect) => Effect.scoped(Effect.flatMap(Layer.build(model), (services) => Effect.provide(effect, services)))
  )

/** Sends the plain request untouched (useful as a sanity anchor). */
export const plain: Way = ({ prompt }) => Effect.succeed(prompt)

/**
 * Hill climbing: turns a list of skill versions into benchmark arms named
 * `<name>@<version>` (falling back to index when two share a version string).
 */
export const versions = <Provider, R>(
  skills: ReadonlyArray<Skill.Skill>,
  writerModel: Model.Model<Provider, LanguageModel.LanguageModel, R>,
  texts: "one text" | "one per picture" = "one per picture"
): Readonly<Record<string, Way<R>>> => {
  const names = Array.map(skills, ({ frontmatter: { metadata, name } }, index) => {
    const version = Option.getOrElse(Record.get(metadata ?? {}, "version"), () => `${index + 1}`)
    return `${name}@${version}`
  })
  const counts = new Map<string, number>()
  return Record.fromEntries(
    Array.map(skills, (skill, index) => {
      const base = Option.getOrElse(Array.get(names, index), () => `skill-${index + 1}`)
      const seen = (counts.get(base) ?? 0) + 1
      counts.set(base, seen)
      const label = seen === 1 ? base : `${base}#${seen}`
      return [label, written(skill.instructions, writerModel, texts)] as const
    })
  )
}

/**
 * Compares ComfyUI's own template rewriter (running in ComfyUI on its text
 * encoder) against a skill (running on `writerModel` or in ComfyUI).
 */
export const againstBaseline = <Provider, R>(options: {
  readonly model: ModelId
  readonly baselineInstructions: string
  readonly skill: Skill.Skill
  readonly writerModel: Model.Model<Provider, LanguageModel.LanguageModel, R>
  readonly baselineTexts?: "one text" | "one per picture" | undefined
}): Readonly<Record<"comfy-baseline" | "skill", Way<ComfyClient.ComfyClient | R>>> => ({
  "comfy-baseline": written(
    options.baselineInstructions,
    models[options.model].comfyRewriter,
    options.baselineTexts ?? "one text"
  ),
  skill: written(options.skill.instructions, options.writerModel, "one per picture")
})

const shareOf = (scores: Readonly<Record<string, Report.Score>>): number => {
  const answered = Array.filterMap(Record.values(scores), (score) =>
    Report.Score.guards.Number(score) ? Result.succeed(score.value) : Result.failVoid
  )
  return answered.length === 0 ? 0 : Number.sumAll(answered) / answered.length
}

const numberOf = (scores: Readonly<Record<string, Report.Score>>, key: string): number =>
  Option.match(Record.get(scores, key), {
    onNone: () => 0,
    onSome: (score) => (Report.Score.guards.Number(score) ? score.value : 0)
  })

/**
 * Stage 1 (no GPU): scores a rewritten prompt against the original request
 * without rendering any picture. Checks:
 * - every item in `idea.checks` is preserved in the rewritten text (`coverage`)
 * - no physical/spatial contradictions (`no_contradictions`)
 * - no invented ethnicity/skin tone or unrequested extra people (`no_unrequested_people`)
 */
export const textCheckScorer = <Provider, R>(judge: Model.Model<Provider, DecisionModel.DecisionModel, R>) =>
  Scorer.grade(
    "textChecks",
    ({ case: idea, output }: { readonly case: Idea; readonly output: { readonly text: string } }) => {
      const checkEntries = Array.map(
        idea.checks,
        (check, index) =>
          [
            `check_${index + 1}`,
            Decision.probability({
              instructions: `The rewritten prompt faithfully preserves this requirement from the request: ${check}`
            })
          ] as const
      )
      const rubric = Decision.make({
        input: Schema.Struct({ request: Schema.String, rewrittenPrompt: Schema.String }),
        decisions: {
          ...Record.fromEntries(checkEntries),
          no_contradictions: Decision.probability({
            instructions:
              "The rewritten prompt is physically and spatially consistent in a single frame, with no contradictory hands, limbs, positions, or text layouts"
          }),
          no_unrequested_people: Decision.probability({
            instructions:
              "The rewritten prompt adds no unrequested people and invents no unrequested ethnicity or skin tone"
          })
        }
      })
      const answered = Scorer.decision(rubric, { model: judge }).score({
        request: idea.prompt,
        rewrittenPrompt: output.text
      })
      return Effect.map(answered, ({ scores }) => Record.fromEntries(scores))
    },
    {
      scores: {
        coverage: (grade) => shareOf(Record.filter(grade, (_, key) => String.startsWith(key, "check_"))),
        consistent: (grade) => numberOf(grade, "no_contradictions"),
        faithfulPeople: (grade) => numberOf(grade, "no_unrequested_people"),
        textScore: (grade) => shareOf(grade)
      }
    }
  )

/**
 * Stage 2 (GPU): scores a rendered picture against the original request's
 * checklist. The judge NEVER sees the rewritten text, so a skill cannot win by
 * omitting hard requirements.
 */
export const pictureCheckScorer = <Provider, R>(judge: Model.Model<Provider, DecisionModel.DecisionModel, R>) =>
  Scorer.grade(
    "checks",
    ({ case: idea, output }: { readonly case: Idea; readonly output: { readonly image: Artifact.Artifact } }) => {
      const rubric = Decision.make({
        input: Schema.Struct({ request: Schema.String, picture: Artifact.Image }),
        decisions: Record.fromEntries(
          Array.map(idea.checks, (check) => [check, Decision.probability({ instructions: check })] as const)
        )
      })
      const answered = Scorer.decision(rubric, { model: judge }).score({
        request: idea.prompt,
        picture: output.image
      })
      return Effect.map(answered, ({ scores }) => Record.fromEntries(scores))
    },
    { scores: { shows: (grade) => shareOf(grade) } }
  )

const adjacentPairs = (arms: ReadonlyArray<string>): ReadonlyArray<readonly [before: string, after: string]> =>
  Array.zip(arms, Array.drop(arms, 1))

/** Stage 1: evaluates rewritten texts with no GPU and compares consecutive arms. */
export const runTextChecks = Effect.fnUntraced(function* <RW, Provider, RJ>(options: {
  readonly name?: string | undefined
  readonly ideas: ReadonlyArray<Idea>
  readonly ways: Readonly<Record<string, Way<RW>>>
  readonly judge: Model.Model<Provider, DecisionModel.DecisionModel, RJ>
  readonly trials?: ReadonlyArray<{ readonly id: string }> | undefined
  readonly concurrency?: number | undefined
}) {
  const test = Eval.make({
    name: options.name ?? "prompt-text-checks",
    cases: options.ideas,
    arms: options.ways,
    trials: options.trials ?? [{ id: "1" }, { id: "2" }],
    run: Effect.fnUntraced(function* ({ arm, case: idea, trial }) {
      const text = yield* arm(idea, trial.id)
      return { text }
    })
  })
  const { cells, report } = yield* Eval.run(test, {
    headline: "textScore",
    scorers: [textCheckScorer(options.judge)],
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency })
  })
  const comparisons = Array.map(adjacentPairs(report.arms), ([before, after]) => ({
    before,
    after,
    textScore: Compare.arms(report, before, after, "textScore"),
    coverage: Compare.arms(report, before, after, "coverage"),
    consistent: Compare.arms(report, before, after, "consistent")
  }))
  return { cells, report, comparisons }
})

/**
 * Stage 2: writes prompts, renders two pictures per idea on `model`, scores
 * pictures against the request checklist, and compares both outcome (`shows`)
 * and visual variety (`Sameness.compareVariety`) across consecutive arms.
 */
export const runPictures = Effect.fnUntraced(function* <RW, Provider, RJ>(options: {
  readonly name?: string | undefined
  readonly model: ModelId
  readonly ideas: ReadonlyArray<Idea>
  readonly ways: Readonly<Record<string, Way<RW>>>
  readonly judge: Model.Model<Provider, DecisionModel.DecisionModel, RJ>
  readonly trials?: ReadonlyArray<{ readonly id: string; readonly seed: number }> | undefined
  readonly concurrency?: number | undefined
}) {
  const target = models[options.model]
  const trials = options.trials ?? [
    { id: "1", seed: 1 },
    { id: "2", seed: 2 }
  ]
  const test = Eval.make({
    name: options.name ?? `prompt-bench-${options.model}`,
    cases: options.ideas,
    arms: options.ways,
    trials,
    run: Effect.fnUntraced(function* ({ arm, case: idea, trial }) {
      const text = yield* arm(idea, trial.id)
      const image = yield* ComfyEval.image(yield* ComfyEval.render(target.draw(text, idea, trial.seed)))
      return { text, image }
    })
  })
  const { cells, report } = yield* Eval.run(test, {
    headline: "shows",
    scorers: [pictureCheckScorer(options.judge)],
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency })
  })
  const pairs = adjacentPairs(report.arms)
  const comparisons = Array.map(pairs, ([before, after]) => ({
    before,
    after,
    shows: Compare.arms(report, before, after, "shows")
  }))
  const variety = yield* Effect.forEach(pairs, ([before, after]) =>
    Effect.map(Sameness.compareVariety(report, before, after), (measured) => ({ before, after, ...measured }))
  )
  return { cells, report, comparisons, variety }
})

/** One human-labeled yes/no trial item for verifying a judge before trusting it. */
export interface CalibrationItem {
  readonly id: string
  readonly request: string
  readonly statement: string
  readonly expected: boolean
  readonly image?: Artifact.Artifact | undefined
  readonly rewrittenPrompt?: string | undefined
}

const scoreCalibrationItem = Effect.fnUntraced(function* <Provider, R>(
  item: CalibrationItem,
  judge: Model.Model<Provider, DecisionModel.DecisionModel, R>,
  threshold: number
) {
  const score =
    item.image !== undefined
      ? yield* Scorer.decision(
          Decision.make({
            input: Schema.Struct({ request: Schema.String, picture: Artifact.Image }),
            decisions: { check: Decision.probability({ instructions: item.statement }) }
          }),
          { model: judge }
        ).score({ request: item.request, picture: item.image })
      : yield* Scorer.decision(
          Decision.make({
            input: Schema.Struct({ request: Schema.String, rewrittenPrompt: Schema.String }),
            decisions: { check: Decision.probability({ instructions: item.statement }) }
          }),
          { model: judge }
        ).score({ request: item.request, rewrittenPrompt: item.rewrittenPrompt ?? "" })
  const first = Option.map(Array.head(score.scores), ([, value]) => value)
  if (Option.isNone(first) || !Report.Score.guards.Number(first.value)) {
    return { id: item.id, expected: item.expected, predicted: Option.none<boolean>() }
  }
  return { id: item.id, expected: item.expected, predicted: Option.some(first.value.value >= threshold) }
})

/**
 * Checks whether `judge` agrees with human yes/no labels (such as finding the
 * waltz/poster faults and agreeing on ~100 user labels).
 */
export const calibrateJudge = Effect.fnUntraced(function* <Provider, R>(
  items: ReadonlyArray<CalibrationItem>,
  judge: Model.Model<Provider, DecisionModel.DecisionModel, R>,
  threshold = 0.5
) {
  const results = yield* Effect.forEach(items, (item) => scoreCalibrationItem(item, judge, threshold))
  let agreed = 0
  let falsePositives = 0
  let falseNegatives = 0
  let unanswered = 0
  for (const row of results) {
    if (Option.isNone(row.predicted)) {
      unanswered++
    } else if (row.predicted.value === row.expected) {
      agreed++
    } else if (row.predicted.value) {
      falsePositives++
    } else {
      falseNegatives++
    }
  }
  const answered = items.length - unanswered
  return {
    total: items.length,
    answered,
    unanswered,
    agreed,
    agreement: answered === 0 ? 0 : agreed / answered,
    falsePositives,
    falseNegatives,
    results
  }
})
