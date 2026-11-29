/**
 * The errors ComfyUI operations fail with, each carrying what a caller needs
 * to act on it: the HTTP status, ComfyUI's per-node report, the prompt id or
 * the workflow path.
 *
 * @since 0.0.0
 */
import { Schema } from "effect"
import { NodeFailure, PromptId, WorkflowPath } from "./ComfySchema.ts"

/**
 * ComfyUI could not be reached, answered with an error status, or sent an
 * answer that could not be read. `status` is the HTTP status when ComfyUI
 * answered at all, so a caller can tell a missing resource (404) from a
 * server that is down.
 *
 * @since 0.0.0
 * @category errors
 */
export class ComfyRequestError extends Schema.TaggedError<ComfyRequestError, { readonly brand: unique symbol }>()(
  "ComfyRequestError",
  {
    message: Schema.String,
    status: Schema.optional(Schema.Int)
  }
) {}

/**
 * ComfyUI rejected a workflow (HTTP 400 from `POST /prompt`). `errorType` is
 * ComfyUI's code (`prompt_outputs_failed_validation`, `missing_node_type`,
 * `invalid_prompt_id`, ...), and `nodeErrors` its per-node report, keyed by
 * node id.
 *
 * @since 0.0.0
 * @category errors
 */
export class PromptValidationError extends Schema.TaggedError<
  PromptValidationError,
  { readonly brand: unique symbol }
>()("PromptValidationError", {
  message: Schema.String,
  errorType: Schema.String,
  nodeErrors: Schema.Record(Schema.String, Schema.Unknown)
}) {}

/**
 * ComfyUI has no queued, running or finished prompt with this id.
 *
 * @since 0.0.0
 * @category errors
 */
export class PromptNotFound extends Schema.TaggedError<PromptNotFound, { readonly brand: unique symbol }>()(
  "PromptNotFound",
  { promptId: PromptId }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return `ComfyUI has no queued, running or finished prompt with the id ${this.promptId}`
  }
}

/**
 * A node raised while the prompt ran. The fields are ComfyUI's report.
 *
 * @since 0.0.0
 * @category errors
 */
export class RunFailed extends Schema.TaggedError<RunFailed, { readonly brand: unique symbol }>()("RunFailed", {
  promptId: PromptId,
  ...NodeFailure.fields
}) {}

/**
 * The prompt was interrupted before it finished.
 *
 * @since 0.0.0
 * @category errors
 */
export class RunInterrupted extends Schema.TaggedError<RunInterrupted, { readonly brand: unique symbol }>()(
  "RunInterrupted",
  { promptId: PromptId, nodeId: Schema.optional(Schema.String) }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return `The prompt ${this.promptId} was interrupted`
  }
}

/**
 * No saved workflow has this path.
 *
 * @since 0.0.0
 * @category errors
 */
export class WorkflowNotFound extends Schema.TaggedError<WorkflowNotFound, { readonly brand: unique symbol }>()(
  "WorkflowNotFound",
  { path: WorkflowPath }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return `No saved workflow is at "${this.path}"`
  }
}

/**
 * A saved workflow already has this path, and the call did not ask to
 * replace it.
 *
 * @since 0.0.0
 * @category errors
 */
export class WorkflowExists extends Schema.TaggedError<WorkflowExists, { readonly brand: unique symbol }>()(
  "WorkflowExists",
  { path: WorkflowPath }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return `A saved workflow is already at "${this.path}"; set overwrite to replace it`
  }
}
