/**
 * The errors ComfyUI operations fail with, each carrying what a caller needs
 * to act on it: why a request failed, ComfyUI's per-node report, the prompt
 * id or the workflow path. The functions with them read that report: what a
 * rejected workflow lacks (`missingInputFiles`, `missingNodeClasses`,
 * `invalidChoices`), whether a node ran out of memory (`isOutOfMemory`), and
 * the report as text (`formatValidationError`).
 *
 * @since 0.0.0
 */
import { Array, Match, Option, Predicate, Record, Result, Schema, String } from "effect"
import {
  AssetHash,
  AssetId,
  ExtraInfo,
  NodeErrors,
  NodeFailure,
  PromptId,
  type ValidationIssue,
  WorkflowPath
} from "./ComfySchema.ts"
import { type Choice, InputSpec, inputSlot } from "./workflow/NodeSpec.ts"

/**
 * Nothing answered at ComfyUI's address, or the connection dropped before the
 * whole answer came, so ComfyUI may or may not have done what was asked. Through a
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
 * `retryAfterMs` is how long to wait before calling again, when a host says so:
 * on a rate limit's 429, and on the 503 of a pool none of whose servers can take
 * the call yet (since 0.0.13).
 *
 * @since 0.0.0
 * @category errors
 */
export class ErrorStatus extends Schema.TaggedError<ErrorStatus, { readonly brand: unique symbol }>()("ErrorStatus", {
  status: Schema.Int,
  message: Schema.String,
  body: Schema.optional(Schema.String),
  retryAfterMs: Schema.optional(Schema.Int)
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
 * comfy("GetSystemStats").pipe(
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

const isRequestError = Schema.is(ComfyRequestError)

// The answers Effect's `HttpClient.isTransientResponse` counts as worth trying again.
const transientStatuses: ReadonlyArray<number> = [408, 429, 500, 502, 503, 504]

/**
 * Whether `error` is a transient request failure worth retrying or tripping a
 * circuit breaker on: nothing answered (`ComfyUnreachable`), or ComfyUI (or a
 * proxy in front of it) answered with 408, 429, 500, 502, 503 or 504.
 *
 * `InvalidAnswer` and other 4xx statuses return `false`, matching Effect's
 * `HttpClient.isTransientError`. So does any other error since 0.0.16, so that it
 * can say which of a run's failures to try again. Give it the `ComfyRequestError`
 * itself: for its `reason` alone it is `false` too.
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
export const isTransient = (error: unknown): boolean =>
  isRequestError(error) &&
  Match.valueTags(error.reason, {
    ComfyUnreachable: () => true,
    ErrorStatus: ({ status }) => Array.contains(transientStatuses, status),
    InvalidAnswer: () => false
  })

/**
 * ComfyUI rejected a workflow (HTTP 400 from `POST /api/prompt`). `errorType` is
 * ComfyUI's code (`prompt_outputs_failed_validation`, `missing_node_type`,
 * `prompt_no_outputs`, `invalid_prompt_id`, ...), `details` what ComfyUI adds
 * to `message` when it adds anything (the id of the node whose class is
 * missing, the problems of the output nodes themselves), `extraInfo` what it
 * adds about the rejection when it adds anything (the node and class of a
 * `missing_node_type`), and `nodeErrors` its report on each node that failed.
 * One code is this library's own: `invalid_workflow`, for what is no workflow or
 * is one in the other format, of which `message` says what to do. Nothing is sent
 * for it, as ComfyUI answers some of these with a bare 500.
 *
 * `formatValidationError` writes the error out to read; `missingInputFiles`,
 * `missingNodeClasses` and `invalidChoices` pick out the problems a caller
 * can act on.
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
  extraInfo: Schema.optional(ExtraInfo),
  nodeErrors: NodeErrors
}) {}

/**
 * Where a validation report is: a `PromptValidationError`, or a `Queued`
 * (also the `Queued` event, or a `PromptState`) whose workflow ComfyUI queued
 * without the outputs that failed.
 *
 * @since 0.0.4
 * @category models
 */
export interface ValidationReport {
  readonly nodeErrors?: NodeErrors | undefined
}

/**
 * A validation issue with the node it is about.
 *
 * @since 0.0.4
 * @category models
 */
export interface NodeIssue extends ValidationIssue {
  readonly nodeId: string
  readonly classType: string
}

/**
 * Every issue in a validation report, node by node, each with its node's id
 * and class.
 *
 * **Example** (Listing the issues of a rejected workflow)
 *
 * ```ts import.meta.vitest
 * import { ComfyError } from "effect-comfy"
 *
 * const error = new ComfyError.PromptValidationError({
 *   message: "Prompt outputs failed validation",
 *   errorType: "prompt_outputs_failed_validation",
 *   nodeErrors: {
 *     "5": {
 *       classType: "EmptyLatentImage",
 *       dependentOutputs: ["9"],
 *       errors: [
 *         {
 *           type: "value_smaller_than_min",
 *           message: "Value 0 smaller than min of 16",
 *           details: "width",
 *           extraInfo: { inputName: "width", receivedValue: 0 }
 *         }
 *       ]
 *     }
 *   }
 * })
 *
 * ComfyError.validationIssues(error).map((issue) => `${issue.nodeId} ${issue.classType}`) // => ["5 EmptyLatentImage"]
 * ```
 *
 * @since 0.0.4
 * @category utils
 */
export const validationIssues = (report: ValidationReport): ReadonlyArray<NodeIssue> =>
  Array.flatMap(Record.toEntries(report.nodeErrors ?? {}), ([nodeId, node]) =>
    Array.map(node.errors, (issue) => ({ ...issue, nodeId, classType: node.classType }))
  )

/**
 * A file a workflow names that ComfyUI could not find, such as an image a
 * `LoadImage` node loads that was never uploaded to this server, or was
 * removed. `file` is the name as the workflow gave it, with its folder
 * annotation (`" [output]"`) when it has one. `inputName` is the input that
 * names it, left out when ComfyUI cannot tell: a class that checks all its
 * inputs at once, such as ComfyUI's `Load3D`, reports the file under each.
 *
 * @since 0.0.4
 * @category models
 */
export interface MissingInputFile {
  readonly nodeId: string
  readonly classType: string
  readonly inputName?: string
  readonly file: string
}

// What a file-loading node's own check says of a file it cannot find:
// "Invalid image file: cat.png", or "Invalid video file", "Invalid audio
// file", "Invalid 3D model file", "Invalid latent file" (ComfyUI's
// `LoadImage`, `LoadVideo`, `LoadAudio`, `Load3D`, `LoadLatent`).
const invalidFile = /^Invalid .+? file: (.+)$/su

// What an issue's `details` say beyond the name of its input, which they
// often are, or start with: "width", "method: 'x' not in [...]", "seed, x,
// invalid literal", and for a node's own check "image - " and its reason.
const detailsOf = (issue: ValidationIssue): string => {
  const { details, extraInfo } = issue
  const { inputName } = extraInfo
  if (inputName === undefined) {
    return details
  }
  if (details === inputName) {
    return ""
  }
  return Option.getOrElse(
    Array.findFirst([`${inputName} - `, `${inputName}: `, `${inputName}, `], (prefix) =>
      String.startsWith(details, prefix) ? Option.some(String.slice(details, prefix.length)) : Option.none()
    ),
    () => details
  )
}

const decodeString = Schema.decodeUnknownOption(Schema.String)

// The choices of the input an issue is about, when ComfyUI sent its
// definition and the input takes one of a list.
const choicesOf = (issue: ValidationIssue): Option.Option<typeof InputSpec.cases.Combo.Type> => {
  const { inputConfig, inputName } = issue.extraInfo
  if (inputName === undefined || Predicate.isNullish(inputConfig)) {
    return Option.none()
  }
  const { spec } = inputSlot(inputName, inputConfig, true)
  return InputSpec.guards.Combo(spec) ? Option.some(spec) : Option.none()
}

// The file an issue says is missing: the reason a node's own check gave, or a
// value not among the choices of an input that uploads files.
const missingFileOf = (issue: ValidationIssue): Option.Option<string> => {
  if (issue.type === "custom_validation_failed") {
    return Option.flatMap(String.match(detailsOf(issue), invalidFile), (match) => Array.get(match, 1))
  }
  if (issue.type === "value_not_in_list" && Option.exists(choicesOf(issue), (combo) => combo.upload !== undefined)) {
    return decodeString(issue.extraInfo.receivedValue)
  }
  return Option.none()
}

/**
 * The files a workflow names that ComfyUI could not find, once per node and
 * file, from two kinds of issue: the check of a node that loads a file
 * failing with "Invalid ... file: name" (ComfyUI's `LoadImage`,
 * `LoadImageMask`, `LoadImageOutput`, `LoadVideo`, `LoadAudio`, `Load3D`,
 * `LoadLatent`, and custom nodes that say it the same way), and a
 * `value_not_in_list` on an input that uploads files. ComfyUI leaves out the
 * choices of a list of over 20, and with them whether the input uploads, so a
 * node without a check of its own and such a list is not found here.
 *
 * Upload the file again, or change the workflow to name one the server has.
 *
 * **Example** (Finding the image a workflow names that the server lacks)
 *
 * ```ts import.meta.vitest
 * import { ComfyError } from "effect-comfy"
 *
 * const error = new ComfyError.PromptValidationError({
 *   message: "Prompt outputs failed validation",
 *   errorType: "prompt_outputs_failed_validation",
 *   nodeErrors: {
 *     "10": {
 *       classType: "LoadImage",
 *       dependentOutputs: ["9"],
 *       errors: [
 *         {
 *           type: "custom_validation_failed",
 *           message: "Custom validation failed for node",
 *           details: "image - Invalid image file: cat.png",
 *           extraInfo: { inputName: "image" }
 *         }
 *       ]
 *     }
 *   }
 * })
 *
 * ComfyError.missingInputFiles(error) // => [{ nodeId: "10", classType: "LoadImage", inputName: "image", file: "cat.png" }]
 * ComfyError.isMissingInputFile(error) // => true
 * ```
 *
 * @since 0.0.4
 * @category utils
 */
export const missingInputFiles = (report: ValidationReport): ReadonlyArray<MissingInputFile> =>
  Array.flatMap(Record.toEntries(report.nodeErrors ?? {}), ([nodeId, node]) => {
    const found = Array.getSomes(
      Array.map(node.errors, (issue) =>
        Option.map(missingFileOf(issue), (file) => ({ file, inputName: issue.extraInfo.inputName }))
      )
    )
    return Array.map(Array.dedupe(Array.map(found, (entry) => entry.file)), (file): MissingInputFile => {
      const inputs = Array.dedupe(
        Array.filterMap(found, (entry) =>
          entry.file === file && entry.inputName !== undefined ? Result.succeed(entry.inputName) : Result.failVoid
        )
      )
      const [inputName, ...others] = inputs
      return inputName !== undefined && Array.isReadonlyArrayEmpty(others)
        ? { nodeId, classType: node.classType, inputName, file }
        : { nodeId, classType: node.classType, file }
    })
  })

/**
 * Whether a validation report names a file ComfyUI could not find (see
 * `missingInputFiles`).
 *
 * @since 0.0.4
 * @category predicates
 */
export const isMissingInputFile = (report: ValidationReport): boolean =>
  Array.isReadonlyArrayNonEmpty(missingInputFiles(report))

/**
 * A node of a workflow whose class ComfyUI does not have, such as one a
 * custom node that is not installed provides. `nodeTitle` is the node's
 * title, the class when the workflow gave none.
 *
 * @since 0.0.4
 * @category models
 */
export interface MissingNodeClass {
  readonly nodeId: string
  readonly classType: string
  readonly nodeTitle?: string
}

/**
 * The node classes ComfyUI rejected a workflow for not having
 * (`missing_node_type`). ComfyUI stops at the first node whose class it
 * lacks, so this holds one at most; it holds none for a node that names no
 * class, which ComfyUI rejects the same way.
 *
 * **Example** (Finding the class a workflow needs)
 *
 * ```ts import.meta.vitest
 * import { ComfyError } from "effect-comfy"
 *
 * const error = new ComfyError.PromptValidationError({
 *   message: "Node 'Upscaler' not found. The custom node may not be installed.",
 *   errorType: "missing_node_type",
 *   details: "Node ID '#7'",
 *   extraInfo: { nodeId: "7", classType: "UltimateSDUpscale", nodeTitle: "Upscaler" },
 *   nodeErrors: {}
 * })
 *
 * ComfyError.missingNodeClasses(error) // => [{ nodeId: "7", classType: "UltimateSDUpscale", nodeTitle: "Upscaler" }]
 * ComfyError.isMissingNodeClass(error) // => true
 * ```
 *
 * @since 0.0.4
 * @category utils
 */
export const missingNodeClasses = (error: PromptValidationError): ReadonlyArray<MissingNodeClass> => {
  const { classType, nodeId, nodeTitle } = error.extraInfo ?? {}
  return error.errorType === "missing_node_type" && nodeId !== undefined && classType !== undefined
    ? [{ nodeId, classType, ...(nodeTitle === undefined ? {} : { nodeTitle }) }]
    : []
}

/**
 * Whether ComfyUI rejected a workflow for a node whose class it does not
 * have, or that names none (`missing_node_type`). Another server, with the
 * custom node installed, may take the workflow.
 *
 * @since 0.0.4
 * @category predicates
 */
export const isMissingNodeClass = (error: PromptValidationError): boolean => error.errorType === "missing_node_type"

/**
 * A value a workflow gave an input that is not among the input's choices
 * (`value_not_in_list`). `value` is the value as the workflow gave it (a
 * list, for an input that takes several); `choices` are the input's choices,
 * left out when ComfyUI left them out, for a list of over 20.
 *
 * @since 0.0.4
 * @category models
 */
export interface InvalidChoice {
  readonly nodeId: string
  readonly classType: string
  readonly inputName: string
  readonly value: unknown
  readonly choices?: ReadonlyArray<Choice>
}

/**
 * The values in a validation report that are not among their input's
 * choices, such as a model file the server does not have. A value of an
 * input that uploads files is also a missing file (`missingInputFiles`).
 *
 * **Example** (Reading a value that is not one of the choices)
 *
 * ```ts import.meta.vitest
 * import { ComfyError } from "effect-comfy"
 *
 * const error = new ComfyError.PromptValidationError({
 *   message: "Prompt outputs failed validation",
 *   errorType: "prompt_outputs_failed_validation",
 *   nodeErrors: {
 *     "3": {
 *       classType: "KSampler",
 *       dependentOutputs: ["9"],
 *       errors: [
 *         {
 *           type: "value_not_in_list",
 *           message: "Value not in list",
 *           details: "scheduler: 'karas' not in ['normal', 'karras']",
 *           extraInfo: {
 *             inputName: "scheduler",
 *             inputConfig: [["normal", "karras"], {}],
 *             receivedValue: "karas"
 *           }
 *         }
 *       ]
 *     }
 *   }
 * })
 *
 * const [choice] = ComfyError.invalidChoices(error)
 * choice?.inputName // => "scheduler"
 * choice?.value // => "karas"
 * choice?.choices // => ["normal", "karras"]
 * ```
 *
 * @since 0.0.4
 * @category utils
 */
export const invalidChoices = (report: ValidationReport): ReadonlyArray<InvalidChoice> =>
  Array.filterMap(validationIssues(report), (issue) => {
    const { inputName, receivedValue } = issue.extraInfo
    if (issue.type !== "value_not_in_list" || inputName === undefined) {
      return Result.failVoid
    }
    const { classType, nodeId } = issue
    return Result.succeed(
      Option.match(choicesOf(issue), {
        onNone: (): InvalidChoice => ({ nodeId, classType, inputName, value: receivedValue }),
        onSome: (combo): InvalidChoice => ({
          nodeId,
          classType,
          inputName,
          value: receivedValue,
          choices: combo.options
        })
      })
    )
  })

const nodeName = (nodeId: string, classType: string): string =>
  classType === "" ? `Node ${nodeId}` : `Node ${nodeId} (${classType})`

const issueLine = (issue: NodeIssue): string => {
  const node = nodeName(issue.nodeId, issue.classType)
  const subject = issue.extraInfo.inputName === undefined ? node : `${node}'s ${issue.extraInfo.inputName}`
  const details = detailsOf(issue)
  return details === "" ? `${subject}: ${issue.message}` : `${subject}: ${issue.message}: ${details}`
}

/**
 * A rejected workflow as text to read: ComfyUI's message, then a line for
 * each issue, naming its node, the node's class and the input, as ComfyUI
 * gives them. ComfyUI's `details` follow the message only when it reports no
 * node, since they repeat the nodes' issues otherwise.
 *
 * **Example** (Writing out why ComfyUI rejected a workflow)
 *
 * ```ts import.meta.vitest
 * import { ComfyError } from "effect-comfy"
 *
 * const error = new ComfyError.PromptValidationError({
 *   message: "Prompt outputs failed validation",
 *   errorType: "prompt_outputs_failed_validation",
 *   details: "Value 0 smaller than min of 16: width",
 *   nodeErrors: {
 *     "5": {
 *       classType: "EmptyLatentImage",
 *       dependentOutputs: ["9"],
 *       errors: [
 *         {
 *           type: "value_smaller_than_min",
 *           message: "Value 0 smaller than min of 16",
 *           details: "width",
 *           extraInfo: { inputName: "width", receivedValue: 0 }
 *         }
 *       ]
 *     }
 *   }
 * })
 *
 * const [head, line] = ComfyError.formatValidationError(error).split("\n")
 * head // => "Prompt outputs failed validation"
 * line // => "  Node 5 (EmptyLatentImage)'s width: Value 0 smaller than min of 16"
 * ```
 *
 * @since 0.0.4
 * @category utils
 */
export const formatValidationError = (error: PromptValidationError): string => {
  const nodes = Record.toEntries(error.nodeErrors)
  const lines = Array.flatMap(nodes, ([nodeId, node]) =>
    Array.isReadonlyArrayNonEmpty(node.errors)
      ? Array.map(node.errors, (issue) => issueLine({ ...issue, nodeId, classType: node.classType }))
      : [`${nodeName(nodeId, node.classType)}: failed validation`]
  )
  const head =
    error.details === undefined || Array.isReadonlyArrayNonEmpty(nodes)
      ? error.message
      : `${error.message} (${error.details})`
  return Array.join([head, ...Array.map(lines, (line) => `  ${line}`)], "\n")
}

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

// The exceptions of a node that ran out of memory, as ComfyUI names them
// (`full_type_name`): PyTorch's for a CUDA, MPS or XPU device
// (`torch.cuda.OutOfMemoryError` in older PyTorch versions), and Python's
// for the host's.
const outOfMemoryTypes: ReadonlyArray<string> = ["torch.OutOfMemoryError", "torch.cuda.OutOfMemoryError", "MemoryError"]

// What the messages of the others say, in lower case. The second is from
// ComfyUI's own memory manager (`comfy-aimdo`), which raises a `RuntimeError`
// when it finds no room on the GPU for the weights a node needs next.
const outOfMemoryMessages: ReadonlyArray<string> = ["out of memory", "vram grow failed"]

/**
 * Whether a node failed for running out of memory, on its device or the
 * host, from ComfyUI's report of it: a `RunFailed`, a failed `HistoryEntry`,
 * a `PromptState`'s `failure`, or a job's `executionError`. PyTorch raises
 * `torch.OutOfMemoryError` for CUDA, MPS and XPU devices, but some of its
 * versions and backends raise a `RuntimeError` or `torch.AcceleratorError`
 * that says "out of memory", which ComfyUI's own check (`is_oom`) reads the
 * same way; so does this, and ComfyUI adds "This error means you ran out of
 * memory on your GPU" to the message of every error it counts. This also counts
 * "VRAM grow failed", from ComfyUI's own memory manager, which ComfyUI does not:
 * it keeps its models loaded after one.
 *
 * A smaller batch or image may run, or a server with more memory.
 *
 * **Example** (Telling a run that ran out of memory from one that failed)
 *
 * ```ts import.meta.vitest
 * import { ComfyError, ComfySchema } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const oom = new ComfyError.RunFailed({
 *   promptId,
 *   nodeId: "3",
 *   exceptionType: "torch.OutOfMemoryError",
 *   message: "CUDA out of memory. Tried to allocate 2.00 GiB"
 * })
 * const mps = new ComfyError.RunFailed({ promptId, exceptionType: "RuntimeError", message: "MPS backend out of memory" })
 * const other = new ComfyError.RunFailed({ promptId, exceptionType: "ValueError", message: "bad value" })
 *
 * ComfyError.isOutOfMemory(oom) // => true
 * ComfyError.isOutOfMemory(mps) // => true
 * ComfyError.isOutOfMemory(other) // => false
 * ```
 *
 * @since 0.0.4
 * @category predicates
 */
export const isOutOfMemory = (failure: NodeFailure): boolean =>
  (failure.exceptionType !== undefined && Array.contains(outOfMemoryTypes, failure.exceptionType)) ||
  Array.some(outOfMemoryMessages, (said) => String.includes(String.toLowerCase(failure.message), said))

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
 * ComfyUI gave no metadata for a model file (`GET /api/view_metadata/{folder}`
 * answered 404, as it does for every reason it has none). `missing` says
 * which, from the folder's listing, which the client reads to tell:
 *
 * - `"folder"`: ComfyUI has no model folder named `folder`.
 * - `"file"`: the folder holds no file named `filename`.
 * - `"metadata"`: the file is there, but ComfyUI reads metadata only from a
 *   `.safetensors` file whose header holds `__metadata__` and is at most
 *   1 MiB, and this one is not such a file.
 *
 * @since 0.0.4
 * @category errors
 */
export class ModelMetadataNotFound extends Schema.TaggedError<
  ModelMetadataNotFound,
  { readonly brand: unique symbol }
>()("ModelMetadataNotFound", {
  folder: Schema.String,
  filename: Schema.String,
  missing: Schema.Literals(["folder", "file", "metadata"])
}) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    if (this.missing === "folder") {
      return `ComfyUI has no model folder named "${this.folder}"`
    }
    if (this.missing === "file") {
      return `ComfyUI's model folder "${this.folder}" has no file named "${this.filename}"`
    }
    // ComfyUI's check is `filename.endswith(".safetensors")`, so case counts.
    return String.endsWith(this.filename, ".safetensors")
      ? `"${this.filename}" in ComfyUI's model folder "${this.folder}" has no metadata ComfyUI reads: its header holds no __metadata__, or is over 1 MiB`
      : `"${this.filename}" in ComfyUI's model folder "${this.folder}" is not a .safetensors file, the only kind ComfyUI reads metadata from`
  }
}

/**
 * `SuggestNodes` was asked about a node class that ComfyUI does not have, or
 * about an input or output that the class does not have. `missing` says which,
 * and `choices` what to ask for instead: the classes whose names are nearest,
 * of which there may be none, or the outputs of the class, or those of its
 * inputs that take a link.
 *
 * @since 0.0.8
 * @category errors
 */
export class NodeSlotNotFound extends Schema.TaggedError<NodeSlotNotFound, { readonly brand: unique symbol }>()(
  "NodeSlotNotFound",
  {
    nodeClass: Schema.String,
    missing: Schema.Literals(["class", "input", "output"]),
    /** The input or output that was asked for. */
    slot: Schema.optional(Schema.String),
    choices: Schema.Array(Schema.String)
  }
) {
  /**
   * @since 0.0.8
   */
  override get message(): string {
    if (this.missing === "class") {
      return Array.isReadonlyArrayNonEmpty(this.choices)
        ? `ComfyUI has no node class "${this.nodeClass}". Did you mean ${Array.join(this.choices, " or ")}?`
        : `ComfyUI has no node class "${this.nodeClass}". SearchNodes finds one by its name or by what it does.`
    }
    const has = Array.isReadonlyArrayNonEmpty(this.choices) ? Array.join(this.choices, ", ") : "none"
    return `${this.nodeClass} has no ${this.missing} "${this.slot}". Its ${this.missing}s: ${has}.`
  }
}

/**
 * A file `UploadStream.buffered` was to upload grew past `maxBytes`, the most
 * it holds before sending the file as one `UploadImage` call. It read no
 * further and sent nothing.
 *
 * @since 0.0.4
 * @category errors
 */
export class UploadTooLarge extends Schema.TaggedError<UploadTooLarge, { readonly brand: unique symbol }>()(
  "UploadTooLarge",
  {
    filename: Schema.String,
    maxBytes: Schema.Int
  }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    return `"${this.filename}" is larger than ${this.maxBytes} bytes, the most an upload sent as one call may hold; UploadStream.direct streams a file to ComfyUI without holding it`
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

/**
 * ComfyUI has no asset with this id. Through a pool, no backend has it.
 *
 * @since 0.0.5
 * @category errors
 */
export class AssetNotFound extends Schema.TaggedError<AssetNotFound, { readonly brand: unique symbol }>()(
  "AssetNotFound",
  { id: AssetId }
) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    return `ComfyUI has no asset with the id ${this.id}`
  }
}

/**
 * ComfyUI has the asset's record, but its file is gone from the disk, so it
 * has no content to send.
 *
 * @since 0.0.5
 * @category errors
 */
export class AssetFileMissing extends Schema.TaggedError<AssetFileMissing, { readonly brand: unique symbol }>()(
  "AssetFileMissing",
  { id: AssetId }
) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    return `The file of the asset ${this.id} is gone from ComfyUI's disk`
  }
}

/**
 * ComfyUI has no file with this hash, so `CreateAssetFromHash` had nothing to
 * make an asset of: send the bytes with `UploadAsset`. Files in ComfyUI's temp
 * folder, and those it has not hashed yet, count as not there. The message
 * leaves `hash` out, as a span records the message of the error it ends with.
 *
 * @since 0.0.5
 * @category errors
 */
export class AssetBlobNotFound extends Schema.TaggedError<AssetBlobNotFound, { readonly brand: unique symbol }>()(
  "AssetBlobNotFound",
  { hash: AssetHash }
) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    return "ComfyUI has no file with this hash"
  }
}

/**
 * ComfyUI's Assets API is switched off, as it is unless ComfyUI was started
 * with `--enable-assets`, or with `--windows-standalone-build`, which turns
 * it on. `CreateAssetFromHash` also needs
 * `--enable-asset-hashing` (`feature: "hashing"`). Trying again changes
 * nothing until ComfyUI is started another way. `GetFeatures` tells before a
 * call whether assets are on, but not whether hashing is.
 *
 * @since 0.0.5
 * @category errors
 */
export class AssetsDisabled extends Schema.TaggedError<AssetsDisabled, { readonly brand: unique symbol }>()(
  "AssetsDisabled",
  { feature: Schema.Literals(["assets", "hashing"]) }
) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    return this.feature === "assets"
      ? "ComfyUI's Assets API is off; start ComfyUI with --enable-assets"
      : "ComfyUI does not make assets from hashes; start it with --enable-asset-hashing"
  }
}

/**
 * ComfyUI refused an asset request for what it asks. `code` is ComfyUI's own,
 * and `reason` its explanation, left out through a host, since it can name
 * files on ComfyUI's disk. The codes of ComfyUI 0.48.0 that this client can
 * meet:
 *
 * - `INVALID_BODY`: an upload whose tags name no folder to store it in, or
 *   several; an unknown `previewId`; an asset as its own preview.
 * - `EMPTY_UPLOAD`: an upload of no bytes.
 * - `HASH_MISMATCH`: an upload whose bytes do not have the `hash` it gave.
 * - `SYSTEM_TAG_FORBIDDEN`: a tag ComfyUI keeps to itself (`missing`,
 *   `preview`).
 * - `INVALID_TAG_FILTER`: a filter that both requires and rejects a tag.
 * - `INVALID_CURSOR`: an `after` from a listing with another `sortBy` or
 *   `sortOrder`, or with `sortBy: "last_access_time"`.
 * - `DEPENDENCY_MISSING`: ComfyUI lacks a Python package that uploads need.
 *
 * @since 0.0.5
 * @category errors
 */
export class AssetRefused extends Schema.TaggedError<AssetRefused, { readonly brand: unique symbol }>()(
  "AssetRefused",
  { code: Schema.String, reason: Schema.optional(Schema.String) }
) {
  /**
   * @since 0.0.5
   */
  override get message(): string {
    return this.reason === undefined
      ? `ComfyUI refused the asset request (${this.code})`
      : `ComfyUI refused the asset request (${this.code}): ${this.reason}`
  }
}
