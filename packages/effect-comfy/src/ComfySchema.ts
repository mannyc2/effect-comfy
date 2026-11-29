/**
 * The values ComfyUI operations take and return, and the errors they fail
 * with: the vocabulary `ComfyRpcs` is written in.
 *
 * Field names follow ComfyUI where a value is ComfyUI's own document passed
 * through (`SystemStats`, `NodeDefinition`, node outputs), and camelCase where
 * the contract shapes the value itself.
 *
 * @since 0.0.0
 */
import { Array, Schema, String } from "effect"

// -----------------------------------------------------------------------------
// Identifiers
// -----------------------------------------------------------------------------

/**
 * The id ComfyUI gives a queued prompt. Branded, so a node id or a file name
 * cannot be passed where a prompt id is expected.
 *
 * @since 0.0.0
 * @category identifiers
 */
export const PromptId = Schema.String.pipe(Schema.brand("PromptId"))

/**
 * @since 0.0.0
 * @category identifiers
 */
export type PromptId = typeof PromptId.Type

/**
 * A prompt id as ComfyUI accepts it from a client: a UUID in lowercase,
 * hyphenated form. Choosing it before sending makes queueing safe to retry,
 * since a lost answer can be checked against the queue and history by id.
 *
 * @since 0.0.0
 * @category identifiers
 */
export const NewPromptId = Schema.String.check(
  Schema.isUUID(),
  Schema.isLowercased({ message: "a prompt id must be a lowercase UUID" })
).pipe(Schema.brand("PromptId"))

// A relative path whose parts are names: no empty part, no `.` or `..`, no
// backslash. ComfyUI refuses paths outside the user's folder too, but this
// makes the mistake ours and typed.
const isRelativePath = Schema.makeFilter<string>(
  (path) =>
    (!String.includes("\\")(path) &&
      Array.every(String.split(path, "/"), (part) => part !== "" && part !== "." && part !== "..")) ||
    "a relative path such as portraits/fox.json, without empty, . or .. parts"
)

// The files the editor lists as workflows: `.json`, not hidden. It keeps its
// own files, such as its bookmarks in `.index.json`, hidden in the same folder.
const isWorkflowFile = Schema.makeFilter<string>(
  (path) =>
    (String.endsWith(".json")(path) && !Array.some(String.split(path, "/"), (part) => String.startsWith(".")(part))) ||
    "a .json file, with no part starting with ."
)

/**
 * A saved workflow's path, relative to the `workflows` folder of the user's
 * data, such as `portraits/fox.json`: a `.json` file, as the editor saves
 * them, and not hidden, so the editor's own files are out of reach. Branded,
 * so a path reaches ComfyUI only once it has been checked
 * (`WorkflowPath.makeUnsafe("portraits/fox.json")`).
 *
 * @since 0.0.0
 * @category identifiers
 */
export const WorkflowPath = Schema.String.check(isRelativePath, isWorkflowFile).pipe(Schema.brand("WorkflowPath"))

/**
 * @since 0.0.0
 * @category identifiers
 */
export type WorkflowPath = typeof WorkflowPath.Type

/**
 * A name in the template gallery: a workflow's, or a custom node's. Branded
 * like `WorkflowPath`.
 *
 * @since 0.0.0
 * @category identifiers
 */
export const GalleryName = Schema.String.check(isRelativePath).pipe(Schema.brand("GalleryName"))

/**
 * @since 0.0.0
 * @category identifiers
 */
export type GalleryName = typeof GalleryName.Type

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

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

// What ComfyUI reports about a node that raised.
const failure = {
  nodeId: Schema.optional(Schema.String),
  nodeType: Schema.optional(Schema.String),
  exceptionType: Schema.optional(Schema.String),
  message: Schema.String
}

/**
 * A node raised while the prompt ran. The fields are ComfyUI's report.
 *
 * @since 0.0.0
 * @category errors
 */
export class RunFailed extends Schema.TaggedError<RunFailed, { readonly brand: unique symbol }>()("RunFailed", {
  promptId: PromptId,
  ...failure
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

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * A compute device as reported by `GET /system_stats`.
 *
 * @since 0.0.0
 * @category models
 */
export const Device = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  index: Schema.optional(Schema.NullOr(Schema.Finite)),
  vram_total: Schema.Finite,
  vram_free: Schema.Finite
})

/**
 * The body of `GET /system_stats`, keeping ComfyUI's field names.
 *
 * @since 0.0.0
 * @category models
 */
export const SystemStats = Schema.Struct({
  system: Schema.Struct({
    os: Schema.String,
    python_version: Schema.String,
    comfyui_version: Schema.optional(Schema.String),
    pytorch_version: Schema.optional(Schema.String),
    ram_total: Schema.optional(Schema.Finite),
    ram_free: Schema.optional(Schema.Finite)
  }),
  devices: Schema.Array(Device)
})

/**
 * @since 0.0.0
 * @category models
 */
export type SystemStats = typeof SystemStats.Type

/**
 * One node class from `GET /object_info`, keeping ComfyUI's field names.
 * Each input spec is ComfyUI's `[type, options]` pair (or, for a choice list,
 * `[choices, options]`), passed through unchanged; `NodeSpec` reads them.
 * Nodes written against ComfyUI's V3 API send `null` for unset fields, so
 * every optional field also accepts `null`. Keys not listed here are dropped.
 *
 * @since 0.0.0
 * @category models
 */
export const NodeDefinition = Schema.Struct({
  name: Schema.String,
  display_name: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  category: Schema.optional(Schema.NullOr(Schema.String)),
  python_module: Schema.optional(Schema.NullOr(Schema.String)),
  output_node: Schema.optional(Schema.NullOr(Schema.Boolean)),
  input: Schema.Struct({
    required: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
    optional: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
    hidden: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)))
  }),
  input_order: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        required: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
        optional: Schema.optional(Schema.NullOr(Schema.Array(Schema.String)))
      })
    )
  ),
  output: Schema.Array(Schema.Unknown),
  output_name: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  output_is_list: Schema.optional(Schema.NullOr(Schema.Array(Schema.Boolean)))
})

/**
 * @since 0.0.0
 * @category models
 */
export type NodeDefinition = typeof NodeDefinition.Type

/**
 * The body of `GET /object_info`: node class to its definition.
 *
 * @since 0.0.0
 * @category models
 */
export const ObjectInfo = Schema.Record(Schema.String, NodeDefinition)

/**
 * @since 0.0.0
 * @category models
 */
export type ObjectInfo = typeof ObjectInfo.Type

/**
 * A workflow in ComfyUI's API format: node id to `{ class_type, inputs }`.
 * Kept open on purpose; ComfyUI validates it.
 *
 * @since 0.0.0
 * @category models
 */
export const Workflow = Schema.Record(Schema.String, Schema.Unknown)

/**
 * @since 0.0.0
 * @category models
 */
export type Workflow = typeof Workflow.Type

/**
 * One of ComfyUI's file folders: where uploads go (`input`), where outputs
 * go (`output`), or scratch space (`temp`).
 *
 * @since 0.0.0
 * @category models
 */
export const FolderType = Schema.Literals(["input", "output", "temp"])

/**
 * @since 0.0.0
 * @category models
 */
export type FolderType = typeof FolderType.Type

/**
 * Where ComfyUI keeps a file: the folder type, a subfolder and a file name.
 *
 * @since 0.0.0
 * @category models
 */
export const ImageRef = Schema.Struct({
  filename: Schema.String,
  subfolder: Schema.String,
  type: FolderType
})

/**
 * @since 0.0.0
 * @category models
 */
export type ImageRef = typeof ImageRef.Type

/**
 * What a node shows in the UI after it runs, as ComfyUI reports it: each key
 * (`images`, `text`, `audio`, ...) maps to a list. An image entry is an
 * `ImageRef`.
 *
 * @since 0.0.0
 * @category models
 */
export const NodeOutput = Schema.Record(Schema.String, Schema.Array(Schema.Unknown))

/**
 * @since 0.0.0
 * @category models
 */
export type NodeOutput = typeof NodeOutput.Type

/**
 * Every node's UI output from one prompt, by node id.
 *
 * @since 0.0.0
 * @category models
 */
export const Outputs = Schema.Record(Schema.String, NodeOutput)

/**
 * One prompt in the queue: its id, and the number that orders it. Queueing a
 * workflow returns one.
 *
 * @since 0.0.0
 * @category models
 */
export const QueueEntry = Schema.Struct({
  promptId: PromptId,
  number: Schema.Finite
})

/**
 * @since 0.0.0
 * @category models
 */
export type QueueEntry = typeof QueueEntry.Type

/**
 * The queue: the running prompt (ComfyUI runs one at a time) and the pending
 * ones in the order they will run.
 *
 * @since 0.0.0
 * @category models
 */
export const Queue = Schema.Struct({
  running: Schema.Array(QueueEntry),
  pending: Schema.Array(QueueEntry)
})

/**
 * @since 0.0.0
 * @category models
 */
export type Queue = typeof Queue.Type

/**
 * A finished prompt from `GET /history`, by how it ended. `outputs` holds what
 * the nodes that ran produced, also when the prompt did not succeed.
 *
 * - `Succeeded`: every node ran.
 * - `Failed`: a node raised; the other fields are ComfyUI's report.
 * - `Interrupted`: the prompt was interrupted, at `nodeId` when ComfyUI says.
 *
 * @since 0.0.0
 * @category models
 */
export const HistoryEntry = Schema.TaggedUnion({
  Succeeded: { promptId: PromptId, number: Schema.Finite, outputs: Outputs },
  Failed: { promptId: PromptId, number: Schema.Finite, outputs: Outputs, ...failure },
  Interrupted: {
    promptId: PromptId,
    number: Schema.Finite,
    outputs: Outputs,
    nodeId: Schema.optional(Schema.String)
  }
})

/**
 * @since 0.0.0
 * @category models
 */
export type HistoryEntry = typeof HistoryEntry.Type

/**
 * What happens to a prompt, from queueing to its outputs. `Run` and
 * `WatchPrompt` emit these and end with `Succeeded`, or fail with `RunFailed`
 * or `RunInterrupted`.
 *
 * - `Queued`: in the queue under `number`.
 * - `Started`: ComfyUI began running it.
 * - `Cached`: these nodes' results came from the cache.
 * - `Executing`: this node is running.
 * - `Progress`: a node's progress bar, `value` of `max`.
 * - `Preview`: a live preview image (only when asked for).
 * - `Executed`: this node produced UI output.
 * - `Succeeded`: the prompt finished; `outputs` is every node's UI output.
 *
 * @since 0.0.0
 * @category models
 */
export const RunEvent = Schema.TaggedUnion({
  Queued: QueueEntry.fields,
  Started: { promptId: PromptId },
  Cached: { promptId: PromptId, nodes: Schema.Array(Schema.String) },
  Executing: { promptId: PromptId, node: Schema.String },
  Progress: {
    promptId: PromptId,
    node: Schema.NullOr(Schema.String),
    value: Schema.Finite,
    max: Schema.Finite
  },
  Preview: {
    promptId: PromptId,
    node: Schema.String,
    format: Schema.Literals(["jpeg", "png"]),
    image: Schema.Uint8Array
  },
  Executed: { promptId: PromptId, node: Schema.String, output: NodeOutput },
  Succeeded: { promptId: PromptId, outputs: Outputs }
})

/**
 * @since 0.0.0
 * @category models
 */
export type RunEvent = typeof RunEvent.Type

/**
 * A saved workflow. `modified` is when its file last changed.
 *
 * @since 0.0.0
 * @category models
 */
export const WorkflowEntry = Schema.Struct({
  path: WorkflowPath,
  size: Schema.optional(Schema.Finite),
  modified: Schema.optional(Schema.DateTimeUtc)
})

/**
 * @since 0.0.0
 * @category models
 */
export type WorkflowEntry = typeof WorkflowEntry.Type

/**
 * A workflow in ComfyUI's template gallery.
 *
 * - `Builtin`: one of ComfyUI's own templates, which come in groups such as
 *   "Basics", with a title and description.
 * - `Custom`: an example a custom node ships, by the node's `module`.
 *
 * @since 0.0.0
 * @category models
 */
export const GalleryEntry = Schema.TaggedUnion({
  Builtin: {
    name: GalleryName,
    group: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    mediaType: Schema.optional(Schema.String)
  },
  Custom: { name: GalleryName, module: GalleryName }
})

/**
 * @since 0.0.0
 * @category models
 */
export type GalleryEntry = typeof GalleryEntry.Type

/**
 * Where a template's workflow comes from.
 *
 * - `Inline`: a workflow the caller sends, in either format.
 * - `Saved`: a workflow saved in ComfyUI, by its path under `workflows`.
 * - `Gallery`: a workflow from ComfyUI's template gallery, by its name, and
 *   its `module` for one a custom node ships.
 *
 * A workflow in the editor's format is converted with
 * `EditorWorkflow.toApi`, and its settings come from the workflow when the
 * call gives none.
 *
 * @since 0.0.0
 * @category models
 */
export const TemplateSource = Schema.TaggedUnion({
  Inline: { workflow: Workflow },
  Saved: { path: WorkflowPath },
  Gallery: { name: GalleryName, module: Schema.optional(GalleryName) }
})

/**
 * @since 0.0.0
 * @category models
 */
export type TemplateSource = typeof TemplateSource.Type

/**
 * A file to upload for an input that takes one, such as LoadImage's `image`.
 *
 * @since 0.0.0
 * @category models
 */
export const Upload = Schema.Struct({
  filename: Schema.String,
  bytes: Schema.Uint8Array
})

/**
 * @since 0.0.0
 * @category models
 */
export type Upload = typeof Upload.Type
