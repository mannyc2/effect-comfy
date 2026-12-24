/**
 * Comparing prompts, workflows and models: run the same cases through two or
 * more versions of something, score what comes out, and say which is better
 * and how sure that is.
 *
 * - `Step`: a function whose results are kept, so nothing is made twice.
 * - `Artifact`: the pictures, kept by the hash of their bytes.
 * - `ComfyEval`: rendering with ComfyUI, as a step.
 * - `Eval`: every case with every version, scored.
 * - `Scorer`: a function, or a rubric that a model answers.
 * - `Compare`: whether one version scored better than another.
 *
 * `docs/evals.md` explains the design. Not yet an entry point of the
 * published package.
 *
 * @since 0.0.5
 */

/**
 * @since 0.0.5
 */
export * as Artifact from "./Artifact.ts"

/**
 * @since 0.0.5
 */
export * as ComfyEval from "./ComfyEval.ts"

/**
 * @since 0.0.5
 */
export * as Compare from "./Compare.ts"

/**
 * @since 0.0.5
 */
export * as Eval from "./Eval.ts"

/**
 * @since 0.0.5
 */
export * as EvalError from "./EvalError.ts"

/**
 * @since 0.0.5
 */
export * as Report from "./Report.ts"

/**
 * @since 0.0.5
 */
export * as Scorer from "./Scorer.ts"

/**
 * @since 0.0.5
 */
export * as Step from "./Step.ts"
