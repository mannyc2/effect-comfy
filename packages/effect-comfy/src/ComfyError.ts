/**
 * The errors ComfyUI operations fail with, each carrying what a caller needs
 * to act on it: why a request failed, ComfyUI's per-node report, the prompt
 * id or the workflow path.
 *
 * @since 0.0.0
 */
import { Array, Match, Predicate, Schema } from "effect"
import { NodeFailure, PromptId, WorkflowPath } from "./ComfySchema.ts"

/**
 * Nothing answered at ComfyUI's address, or the connection dropped before the
 * answer came, so ComfyUI may or may not have done what was asked. Through a
 * `ComfyHost`, the host could not be reached either. The message names no
 * address, so a host can pass it on to its callers.
 *
 * @since 0.0.0
 * @category errors
 */
export class ComfyUnreachable extends Schema.TaggedError<ComfyUnreachable, { readonly brand: unique symbol }>()(
  "ComfyUnreachable",
  {}
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return "ComfyUI could not be reached"
  }
}

/**
 * ComfyUI answered with an error status, such as 404 for a model folder or a
 * gallery workflow it does not have. A host's refusal of its token is a 401.
 * `message` says what the status means for the call; `body` is the text
 * ComfyUI answered with, when it sent any, such as its reason for a 400.
 * ComfyUI's API documents few of its error answers, so the body is kept as
 * sent rather than read into a shape, up to its first 4096 characters.
 * Through a `ComfyHost` there is no body: it could name ComfyUI's address.
 *
 * @since 0.0.0
 * @category errors
 */
export class ErrorStatus extends Schema.TaggedError<ErrorStatus, { readonly brand: unique symbol }>()("ErrorStatus", {
  status: Schema.Int,
  message: Schema.String,
  body: Schema.optional(Schema.String)
}) {}

/**
 * ComfyUI answered, but not with what this client expected: a body that
 * could not be read, or of another shape. A ComfyUI version that changed an
 * answer, or a server that is not ComfyUI, reports this.
 *
 * @since 0.0.0
 * @category errors
 */
export class InvalidAnswer extends Schema.TaggedError<InvalidAnswer, { readonly brand: unique symbol }>()(
  "InvalidAnswer",
  {
    status: Schema.Int,
    message: Schema.String
  }
) {}

/**
 * A request to ComfyUI failed, for the `reason` it carries:
 *
 * - `ComfyUnreachable`: nothing answered.
 * - `ErrorStatus`: ComfyUI answered with an error status.
 * - `InvalidAnswer`: ComfyUI's answer could not be read.
 *
 * Handle one reason with `Effect.catchReason`, as with Effect's own
 * `HttpClientError`:
 *
 * ```ts
 * comfy("GetSystemStats", undefined).pipe(
 *   Effect.catchReason("ComfyRequestError", "ComfyUnreachable", () => Effect.succeed(undefined))
 * )
 * ```
 *
 * @since 0.0.0
 * @category errors
 */
export class ComfyRequestError extends Schema.TaggedError<ComfyRequestError, { readonly brand: unique symbol }>()(
  "ComfyRequestError",
  { reason: Schema.Union([ComfyUnreachable, ErrorStatus, InvalidAnswer]) }
) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return this.reason.message
  }

  /**
   * The HTTP status ComfyUI answered with, or `undefined` when nothing
   * answered.
   *
   * @since 0.0.0
   */
  get status(): number | undefined {
    return Predicate.isTagged(this.reason, "ComfyUnreachable") ? undefined : this.reason.status
  }

  /**
   * The text ComfyUI answered an error status with, or `undefined` when it
   * sent none or the request did not fail for its status.
   *
   * @since 0.0.0
   */
  get body(): string | undefined {
    return Predicate.isTagged(this.reason, "ErrorStatus") ? this.reason.body : undefined
  }
}

// The answers Effect's `HttpClient.isTransientResponse` counts as worth trying again.
const transientStatuses: ReadonlyArray<number> = [408, 429, 500, 502, 503, 504]

/**
 * Whether `error` is a transient request failure worth retrying or tripping a
 * circuit breaker on: nothing answered (`ComfyUnreachable`), or ComfyUI (or a
 * proxy in front of it) answered with 408, 429, or 500–504.
 *
 * `InvalidAnswer` and other 4xx statuses return `false`, matching Effect's
 * `HttpClient.isTransientError`.
 *
 * **Example** (Checking whether a request failure is transient)
 *
 * ```ts import.meta.vitest
 * import { ComfyError } from "effect-comfy"
 *
 * const down = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
 * const missing = new ComfyError.ComfyRequestError({ reason: new ComfyError.ErrorStatus({ status: 404, message: "Not found" }) })
 *
 * ComfyError.isTransient(down) // => true
 * ComfyError.isTransient(missing) // => false
 * ```
 *
 * @since 0.0.3
 * @category predicates
 */
export const isTransient = (error: ComfyRequestError): boolean =>
  Match.valueTags(error.reason, {
    ComfyUnreachable: () => true,
    ErrorStatus: ({ status }) => Array.contains(transientStatuses, status),
    InvalidAnswer: () => false
  })

/**
 * ComfyUI rejected a workflow (HTTP 400 from `POST /prompt`). `errorType` is
 * ComfyUI's code (`prompt_outputs_failed_validation`, `missing_node_type`,
 * `invalid_prompt_id`, ...), `details` what ComfyUI adds to `message` when it
 * adds anything (the id of the node whose class is missing, the problems of
 * the output nodes themselves), and `nodeErrors` its per-node report, keyed
 * by node id.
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
  details: Schema.optional(Schema.String),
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
