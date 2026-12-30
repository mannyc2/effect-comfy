/**
 * Why a workflow cannot be converted. By itself, so that `GraphCodegen` can fail
 * with it without `Template`, which `settings` needs.
 */
import { Array, Schema } from "effect"
import { describe, WorkflowProblem } from "../../WorkflowProblem.ts"

/**
 * A workflow cannot be converted from the editor's format to the API format or
 * back, or be written as code (`GraphCodegen.generate`). `problems` lists every
 * reason, so they can all be fixed in one pass.
 *
 * @since 0.0.0
 * @category errors
 */
export class ConversionFailed extends Schema.TaggedError<ConversionFailed, { readonly brand: unique symbol }>()(
  "ConversionFailed",
  { problems: Schema.NonEmptyArray(WorkflowProblem) }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return Array.join(
      Array.map(this.problems, (problem) => describe(problem)),
      "\n"
    )
  }
}
