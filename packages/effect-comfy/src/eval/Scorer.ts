/**
 * Scorers: what turns a cell's output into scores.
 *
 * A scorer is a function (`make`), a judge whose one answer gives several
 * scores (`grade`), or a rubric that a model answers (`decision`). Which text a
 * judge is given decides what it measures: the person's request, and it scores
 * the outcome; the text written for ComfyUI, and it scores only the render.
 *
 * @since 0.0.5
 */
import { Array, Effect, Layer, Option, Predicate, Record, Result, Schema } from "effect"
import { type Decision, DecisionModel, Model } from "effect/ai"
import type { Artifacts } from "./Artifact.ts"
import type { StoreError } from "./EvalError.ts"
import { failureText } from "./internal/failure.ts"
import { Score } from "./Report.ts"
import * as Step from "./Step.ts"

/**
 * What a scorer gives for one input: its scores, and the grades they were read
 * from by name, which `grade` gives. A grade is missing when its judge failed.
 *
 * @since 0.0.5
 * @category models
 */
export interface Scored<out Name extends string, out Grades = unknown> {
  readonly scores: ReadonlyArray<readonly [name: Name, score: Score]>
  readonly grades: Partial<Grades>
}

/**
 * Gives a score for each of `names`, from an input such as a cell, and a grade
 * for each of `gradeNames`. `source` stands for how it scores: two scores of
 * one name are only compared when their sources are equal. `onFailure` is the
 * score of a cell that failed.
 *
 * What goes wrong with a score is a `Failed` score. Only a `StoreError` is a
 * failure of `score`, and ends the eval.
 *
 * @since 0.0.5
 * @category models
 */
export interface Scorer<in In, out Name extends string, out R = never, out Grades = unknown> {
  readonly names: ReadonlyArray<Name>
  readonly gradeNames: ReadonlyArray<string>
  readonly source: Effect.Effect<string, never, R>
  readonly onFailure: number | undefined
  readonly score: (input: In) => Effect.Effect<Scored<Name, Grades>, StoreError, R>
}

/**
 * What a scorer's function may give: a number, yes or no, or one of `label`,
 * `skip` and `noted`. A text is not among them, since one given by mistake
 * would count as a label.
 *
 * @since 0.0.5
 * @category models
 */
export type Answer = number | boolean | Score

/**
 * @since 0.0.5
 * @category models
 */
export interface Options {
  /** Change it when the scorer changes, so that scores made before are not compared with new ones. */
  readonly version?: string | number | undefined
  /**
   * The score of a cell whose `run` failed. Left out, it has none: its pair is left out, and the failure counted.
   * When the scorer itself fails, as a judge that is down does, the pair is left out either way: that says
   * nothing against the arm.
   */
  readonly onFailure?: number | undefined
}

/**
 * A score that names a kind, such as `photo` or `drawing`. Labels are counted
 * rather than compared.
 *
 * @since 0.0.5
 * @category answers
 */
export const label = (value: string, note?: string): Score =>
  Score.cases.Label.make({ value, ...(note === undefined ? {} : { note }) })

/**
 * No score, because the question does not apply to this cell.
 *
 * @since 0.0.5
 * @category answers
 */
export const skip = (reason: string): Score => Score.cases.Skipped.make({ reason })

/**
 * A number, or yes or no, with a note that says why.
 *
 * @since 0.0.5
 * @category answers
 */
export const noted = (value: number | boolean, note: string): Score =>
  Predicate.isBoolean(value) ? Score.cases.Boolean.make({ value, note }) : numberScore(value, note)

const noAnswer = (error: string): Score => Score.cases.Failed.make({ error })

const numberScore = (value: number, note?: string): Score =>
  Number.isFinite(value)
    ? Score.cases.Number.make({ value, ...(note === undefined ? {} : { note }) })
    : noAnswer(`The scorer gave ${value}`)

const toScore = (answer: Answer): Score =>
  Predicate.isNumber(answer)
    ? numberScore(answer)
    : Predicate.isBoolean(answer)
      ? Score.cases.Boolean.make({ value: answer })
      : answer

// A scorer's own version, for one that is not told apart by a rubric and a model.
const versionOf = (options: Options | undefined) => Effect.succeed(`${options?.version ?? ""}`)

// Read off what the function gives: inferred apart, it would be `unknown` for one that gives a plain number.
type ServicesOf<Given> = Given extends Effect.Effect<unknown, unknown, infer R> ? R : never

/**
 * One score, from a function of the cell. It may be an Effect, such as a call
 * of a step that asks a model.
 *
 * @since 0.0.5
 * @category constructors
 */
export function make<const Name extends string, In, Given extends Answer | Effect.Effect<Answer, unknown, unknown>>(
  name: Name,
  f: (input: In) => Given,
  options?: Options
): Scorer<In, Name, ServicesOf<Given>>
export function make<const Name extends string, In, E, R>(
  name: Name,
  f: (input: In) => Answer | Effect.Effect<Answer, E, R>,
  options?: Options
): Scorer<In, Name, R> {
  return {
    names: [name],
    gradeNames: [],
    source: versionOf(options),
    onFailure: options?.onFailure,
    score: (input) =>
      Effect.suspend(() => {
        const answer = f(input)
        return Effect.isEffect(answer)
          ? Effect.matchEffect(answer, {
              onSuccess: (given) => Effect.succeed(toScore(given)),
              onFailure: (error) => Effect.map(failureText(error), (text) => noAnswer(text))
            })
          : Effect.succeed(toScore(answer))
      }).pipe(Effect.map((score) => ({ scores: [[name, score]], grades: {} })))
  }
}

/**
 * Several scores from one answer, such as a judge's whole verdict. `f` asks
 * once, as an Effect, and each of `scores` reads one score from what it gives.
 *
 * The answer itself is the cell's grade: `Eval.run` gives it in
 * `cell.grades`, under `name`, for what no score can say, such as a list of
 * defects. When `f` fails, every one of its scores fails, and there is no
 * grade. The cell keeps its output.
 *
 * **Example** (Reading two scores from one verdict)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Eval, Scorer } from "effect-comfy/eval"
 *
 * const shouting = Eval.make({
 *   name: "shouting",
 *   cases: [{ id: "a cat" }],
 *   arms: { plain: "", loud: "!" },
 *   trials: [{ id: "1" }],
 *   run: (cell) => Effect.succeed(`${cell.case.id}${cell.arm}`)
 * })
 *
 * const verdict = Scorer.grade(
 *   "verdict",
 *   (cell: { readonly output: string }) =>
 *     Effect.succeed({ length: cell.output.length, marks: cell.output.match(/!/g) ?? [] }),
 *   { scores: { length: (grade) => grade.length, loud: (grade) => grade.marks.length > 0 } }
 * )
 *
 * const { cells } = await Effect.runPromise(
 *   Eval.run(shouting, { scorers: [verdict] }).pipe(Effect.provide(Eval.layerMemory))
 * )
 *
 * cells[1]?.report.scores.loud // => { _tag: "Boolean", value: true }
 * cells[1]?.grades.verdict // => { length: 6, marks: ["!"] }
 * ```
 *
 * @since 0.0.5
 * @category constructors
 */
export const grade = <const Name extends string, In, Grade, E, R, ScoreName extends string>(
  name: Name,
  f: (input: In) => Effect.Effect<Grade, E, R>,
  options: Options & { readonly scores: Readonly<Record<ScoreName, (grade: Grade) => Answer>> }
): Scorer<In, ScoreName, R, Readonly<Record<Name, Grade>>> => {
  const names = Record.keys(options.scores)
  return {
    names,
    gradeNames: [name],
    source: versionOf(options),
    onFailure: options.onFailure,
    score: (input) =>
      Effect.matchEffect(
        Effect.suspend(() => f(input)),
        {
          onSuccess: (given) =>
            Effect.succeed({
              scores: Array.map(names, (each) => [each, toScore(options.scores[each](given))] as const),
              grades: Record.singleton(name, given)
            }),
          onFailure: (error) =>
            Effect.map(failureText(error), (text) => ({
              scores: Array.map(names, (each) => [each, noAnswer(text)] as const),
              grades: {}
            }))
        }
      )
  }
}

const Outcomes = Schema.Record(Schema.String, Score)

// Some of a rubric's questions got no answer. It fails the step, so that the
// next run asks again, and carries the answers there are.
class SomeUnanswered {
  readonly outcomes: typeof Outcomes.Type
  constructor(outcomes: typeof Outcomes.Type) {
    this.outcomes = outcomes
  }
}

type Question = Decision.Classify<string> | Decision.Rate<string> | Decision.Probability

const readAnswer = (question: Question, answer: Decision.Answer<Question>): Score => {
  if ("probability" in answer) {
    return numberScore(answer.probability)
  }
  if ("rating" in answer) {
    const best = Predicate.isTagged(question, "Rate") ? question.criteria.length - 1 : 1
    return numberScore(answer.rating / best, answer.label)
  }
  return label(answer.label)
}

/**
 * One score for each decision of a rubric, answered by `model`. A probability
 * is the score as it is, a rating is scaled to 0 to 1 and noted with its
 * level, and a classification is a label.
 *
 * The answers are kept as a step's are, by the rubric, the input, and the
 * model's provider and name, so scoring again asks nothing. A decision the
 * model refuses fails that score alone. The report lists each call of the
 * judge, with the model that answered and the tokens it took.
 *
 * The model is given here and not read from the context, where the writer's
 * would be. For a picture in the rubric's `input`, use `Artifact.Image`.
 *
 * @since 0.0.5
 * @category constructors
 */
export const decision = <
  Input extends Schema.Constraint,
  const Questions extends Record<string, Question>,
  Provider,
  R
>(
  rubric: Decision.Definition<Input, Questions>,
  options: Options & { readonly model: Model.Model<Provider, DecisionModel.DecisionModel, R> }
): Scorer<Input["Type"], keyof Questions & string, R | Step.StepCache | Artifacts | Input["EncodingServices"]> => {
  const input: Schema.Codec<Input["Type"], Schema.Json, Input["DecodingServices"], Input["EncodingServices"]> =
    Schema.toCodecJson(rubric.input)
  const ask = Step.make("judge", {
    version: 1,
    payload: { judge: Schema.String, input },
    success: Outcomes,
    run: Effect.fnUntraced(function* (payload: { readonly input: Input["Type"] }) {
      const response = yield* DecisionModel.decideSettled(rubric, { input: payload.input })
      const { inputTokens, outputTokens } = response.usage
      yield* Effect.forEach(
        Record.toEntries({ model: response.modelId, inputTokens, outputTokens }),
        ([name, value]) => (value === undefined ? Effect.void : Step.annotate(name, value)),
        { discard: true }
      )
      const outcomes = Record.map(rubric.decisions, (question, name) =>
        Option.match(Record.get(response.outcomes, name), {
          onNone: () => noAnswer("The judge gave no answer"),
          onSome: (outcome) =>
            Result.match(outcome, {
              onFailure: ({ description }) => noAnswer(description),
              onSuccess: (answer) => readAnswer(question, answer)
            })
        })
      )
      return Record.some(outcomes, (score) => Score.guards.Failed(score))
        ? yield* Effect.fail(new SomeUnanswered(outcomes))
        : outcomes
    })
  })
  // The model is there for the judge alone, and closed after each answer.
  const withModel = <A, E, R2>(effect: Effect.Effect<A, E, R2>) =>
    Effect.scoped(Effect.flatMap(Layer.build(options.model), (model) => Effect.provide(effect, model)))
  // Who answers which questions.
  const judge = Effect.gen(function* () {
    const { hash } = yield* Step.StepCache
    return yield* hash([yield* Model.ProviderName, yield* Model.ModelName, options.version ?? "", rubric.decisions])
  })
  const names = Record.keys(rubric.decisions)
  return {
    names,
    gradeNames: [],
    source: withModel(judge),
    onFailure: options.onFailure,
    score: Effect.fnUntraced(function* (given: Input["Type"]) {
      const outcomes = yield* ask({ judge: yield* judge, input: given }).pipe(
        Effect.catch((error) =>
          error instanceof SomeUnanswered
            ? Effect.succeed(error.outcomes)
            : Effect.map(failureText(error), (text) => Record.map(rubric.decisions, () => noAnswer(text)))
        )
      )
      const scores = Array.map(names, (name) => {
        const score = Option.getOrElse(Record.get(outcomes, name), () => noAnswer("The judge gave no answer"))
        return [name, score] as const
      })
      return { scores, grades: {} }
    }, withModel)
  }
}

/**
 * Fits a scorer to another input, such as a judge of a request and a picture
 * to the cells of an eval that has both. One judge then serves many evals.
 *
 * @since 0.0.5
 * @category combinators
 */
export const mapInput = <In, Name extends string, R, Grades, From>(
  self: Scorer<In, Name, R, Grades>,
  f: (input: From) => In
): Scorer<From, Name, R, Grades> => ({ ...self, score: (input) => Effect.suspend(() => self.score(f(input))) })

type Prefixed<Prefix extends string, Grades> = {
  readonly [Name in keyof Grades & string as `${Prefix}${Name}`]: Grades[Name]
}

/**
 * Puts `prefix` before the name of each score and grade, so that two judges
 * can answer one rubric in the same eval.
 *
 * @since 0.0.5
 * @category combinators
 */
export function prefix<In, Name extends string, R, Grades, const Prefix extends string>(
  self: Scorer<In, Name, R, Grades>,
  prefixed: Prefix
): Scorer<In, `${Prefix}${Name}`, R, Prefixed<Prefix, Grades>>
export function prefix<In, R>(
  self: Scorer<In, string, R, Readonly<Record<string, unknown>>>,
  prefixed: string
): Scorer<In, string, R, Readonly<Record<string, unknown>>> {
  const named = (name: string) => `${prefixed}${name}`
  return {
    ...self,
    names: Array.map(self.names, (name) => named(name)),
    gradeNames: Array.map(self.gradeNames, (name) => named(name)),
    score: (input) =>
      Effect.map(self.score(input), ({ grades, scores }) => ({
        scores: Array.map(scores, ([name, score]) => [named(name), score] as const),
        grades: Record.mapKeys(grades, (name) => named(name))
      }))
  }
}
