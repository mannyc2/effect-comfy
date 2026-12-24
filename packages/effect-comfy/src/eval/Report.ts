/**
 * What an eval found, as a value to save: the scores of every cell, the
 * pictures behind them and how each was made.
 *
 * It holds the artifacts of an output and none of its other values. Run the
 * eval again to get those: its steps are read back.
 *
 * @since 0.0.5
 */
import { Schema } from "effect"
import { Artifact } from "./Artifact.ts"
import { StepCall } from "./Step.ts"

const note = Schema.optional(Schema.String)

/**
 * One score of one cell. `Skipped` says the question did not apply. `Failed`
 * says it did, and its scorer got no answer. A cell that failed has no scores.
 *
 * @since 0.0.5
 * @category models
 */
export const Score = Schema.TaggedUnion({
  Number: { value: Schema.Finite, note },
  Boolean: { value: Schema.Boolean, note },
  Label: { value: Schema.String, note },
  Skipped: { reason: Schema.String },
  Failed: { error: Schema.String }
})

/**
 * @since 0.0.5
 * @category models
 */
export type Score = typeof Score.Type

/**
 * How a score was made. `source` stands for its scorer: its version, or the
 * hash of a judge's rubric and model. Scores of one name are only compared
 * when their sources are equal. `onFailure` is the score of a cell that
 * failed; left out, it has none and its pair is left out. It is never the score
 * of a cell that was made and whose scorer failed.
 *
 * @since 0.0.5
 * @category models
 */
export const ScoreInfo = Schema.Struct({
  source: Schema.String,
  onFailure: Schema.optional(Schema.Finite)
})

/**
 * @since 0.0.5
 * @category models
 */
export type ScoreInfo = typeof ScoreInfo.Type

/**
 * One case, tried with one arm, one time. `caseHash` tells whether the case
 * was edited between two reports. `error` says why the cell gave no output.
 * `steps` are the calls that made its output, and `scorerSteps` those its
 * scorers made, such as a judge's. Both list the calls made inside a step
 * before that step, told apart by `within`.
 *
 * @since 0.0.5
 * @category models
 */
export const Cell = Schema.Struct({
  caseId: Schema.String,
  caseHash: Schema.String,
  armId: Schema.String,
  trialId: Schema.String,
  error: Schema.optional(Schema.String),
  scores: Schema.Record(Schema.String, Score),
  artifacts: Schema.Array(Artifact),
  steps: Schema.Array(StepCall),
  scorerSteps: Schema.Array(StepCall)
})

/**
 * @since 0.0.5
 * @category models
 */
export type Cell = typeof Cell.Type

/**
 * A whole eval's report. Save it as JSON with
 * `Schema.fromJsonString(Schema.toCodecJson(Report.Report))`.
 *
 * @since 0.0.5
 * @category models
 */
export const Report = Schema.Struct({
  name: Schema.String,
  madeAt: Schema.DateTimeUtcFromString,
  arms: Schema.Array(Schema.String),
  headline: Schema.optional(Schema.String),
  scores: Schema.Record(Schema.String, ScoreInfo),
  cells: Schema.Array(Cell)
})

/**
 * A report, with the names of its arms and scores when they are known: one
 * that `Eval.run` gives knows them, one read from a file does not.
 *
 * @since 0.0.5
 * @category models
 */
export interface Report<Arm extends string = string, Name extends string = string> extends Omit<
  typeof Report.Type,
  "arms" | "headline" | "scores"
> {
  readonly arms: ReadonlyArray<Arm>
  readonly headline?: Name | undefined
  readonly scores: Readonly<Record<Name, ScoreInfo>>
}
