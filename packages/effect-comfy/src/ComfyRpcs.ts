/**
 * The ComfyUI operations as one RPC contract.
 *
 * Every surface (the in-process client, the CLI, the MCP server, the host a
 * frontend talks to) is derived from this group, so an operation is defined
 * once: its payload, success, error, description and MCP hints.
 *
 * This module holds the contract only. `ComfyHandlers` implements it against a
 * ComfyUI server; `RpcCli` and `RpcMcp` turn it into a CLI and MCP tools.
 *
 * Field names follow ComfyUI where a value is ComfyUI's own document passed
 * through (`SystemStats`, `NodeDefinition`, node outputs), and camelCase where
 * the contract shapes the value itself.
 *
 * @since 0.0.0
 */
import { Array, Schema, String } from "effect"
import { Tool } from "effect/ai"
import { OpenRpc, Rpc, RpcGroup } from "effect/rpc"
import * as EditorWorkflow from "./EditorWorkflow.ts"
import * as Template from "./Template.ts"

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
  { promptId: Schema.String }
) {}

/**
 * A node raised while the prompt ran. The fields are ComfyUI's report.
 *
 * @since 0.0.0
 * @category errors
 */
export class RunFailed extends Schema.TaggedError<RunFailed, { readonly brand: unique symbol }>()("RunFailed", {
  promptId: Schema.String,
  nodeId: Schema.optional(Schema.String),
  nodeType: Schema.optional(Schema.String),
  exceptionType: Schema.optional(Schema.String),
  message: Schema.String
}) {}

/**
 * The prompt was interrupted before it finished.
 *
 * @since 0.0.0
 * @category errors
 */
export class RunInterrupted extends Schema.TaggedError<RunInterrupted, { readonly brand: unique symbol }>()(
  "RunInterrupted",
  { promptId: Schema.String, nodeId: Schema.optional(Schema.String) }
) {}

/**
 * No saved workflow has this path.
 *
 * @since 0.0.0
 * @category errors
 */
export class WorkflowNotFound extends Schema.TaggedError<WorkflowNotFound, { readonly brand: unique symbol }>()(
  "WorkflowNotFound",
  { path: Schema.String }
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
  { path: Schema.String }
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
 * A prompt id as ComfyUI accepts it from a client: a UUID in lowercase,
 * hyphenated form. Choosing it before sending makes queueing safe to retry,
 * since a lost answer can be checked against the queue and history by id.
 *
 * @since 0.0.0
 * @category models
 */
export const PromptId = Schema.String.check(
  Schema.isUUID(),
  Schema.isLowercased({ message: "a prompt id must be a lowercase UUID" })
)

/**
 * The result of queueing a workflow.
 *
 * @since 0.0.0
 * @category models
 */
export const QueuedPrompt = Schema.Struct({
  promptId: Schema.String,
  number: Schema.Finite
})

/**
 * Where ComfyUI keeps a file: the folder type, a subfolder and a file name.
 *
 * @since 0.0.0
 * @category models
 */
export const ImageRef = Schema.Struct({
  filename: Schema.String,
  subfolder: Schema.String,
  type: Schema.Literals(["output", "input", "temp"])
})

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
 * One prompt in the queue.
 *
 * @since 0.0.0
 * @category models
 */
export const QueueEntry = Schema.Struct({
  promptId: Schema.String,
  number: Schema.Finite
})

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
 * Why a finished prompt did not succeed.
 *
 * @since 0.0.0
 * @category models
 */
export const RunError = Schema.Struct({
  nodeId: Schema.optional(Schema.String),
  nodeType: Schema.optional(Schema.String),
  exceptionType: Schema.optional(Schema.String),
  message: Schema.String
})

/**
 * A finished prompt from `GET /history`.
 *
 * @since 0.0.0
 * @category models
 */
export const HistoryEntry = Schema.Struct({
  promptId: Schema.String,
  number: Schema.Finite,
  status: Schema.Literals(["success", "error", "interrupted"]),
  outputs: Schema.Record(Schema.String, NodeOutput),
  error: Schema.optional(RunError)
})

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
  Queued: { promptId: Schema.String, number: Schema.Finite },
  Started: { promptId: Schema.String },
  Cached: { promptId: Schema.String, nodes: Schema.Array(Schema.String) },
  Executing: { promptId: Schema.String, node: Schema.String },
  Progress: {
    promptId: Schema.String,
    node: Schema.NullOr(Schema.String),
    value: Schema.Finite,
    max: Schema.Finite
  },
  Preview: {
    promptId: Schema.String,
    node: Schema.String,
    format: Schema.Literals(["jpeg", "png"]),
    image: Schema.Uint8Array
  },
  Executed: { promptId: Schema.String, node: Schema.String, output: NodeOutput },
  Succeeded: { promptId: Schema.String, outputs: Schema.Record(Schema.String, NodeOutput) }
})

/**
 * @since 0.0.0
 * @category models
 */
export type RunEvent = typeof RunEvent.Type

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
    (String.endsWith(".json")(path) && !Array.some(String.split(path, "/"), String.startsWith("."))) ||
    "a .json file, with no part starting with ."
)

/**
 * A saved workflow's path, relative to the `workflows` folder of the user's
 * data, such as `portraits/fox.json`: a `.json` file, as the editor saves
 * them, and not hidden, so the editor's own files are out of reach.
 *
 * @since 0.0.0
 * @category models
 */
export const WorkflowPath = Schema.String.check(isRelativePath, isWorkflowFile)

/**
 * A saved workflow. `modified` is when its file last changed.
 *
 * @since 0.0.0
 * @category models
 */
export const WorkflowEntry = Schema.Struct({
  path: Schema.String,
  size: Schema.optional(Schema.Finite),
  modified: Schema.optional(Schema.DateTimeUtc)
})

/**
 * A workflow in ComfyUI's template gallery. `module` is the custom node that
 * ships it, absent for ComfyUI's own templates, which come in groups such as
 * "Basics".
 *
 * @since 0.0.0
 * @category models
 */
export const GalleryEntry = Schema.Struct({
  name: Schema.String,
  module: Schema.optional(Schema.String),
  group: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  mediaType: Schema.optional(Schema.String)
})

/**
 * A name in the template gallery: a workflow's, or a custom node's.
 *
 * @since 0.0.0
 * @category models
 */
export const GalleryName = Schema.String.check(isRelativePath)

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

const RunErrors = Schema.Union([ComfyRequestError, PromptValidationError, RunFailed, RunInterrupted])

// Why a template could not be loaded.
const TemplateErrors = [
  Template.TemplateInvalid,
  EditorWorkflow.ConversionFailed,
  WorkflowNotFound,
  ComfyRequestError
] as const

const WatchErrors = Schema.Union([ComfyRequestError, PromptNotFound, RunFailed, RunInterrupted])

// -----------------------------------------------------------------------------
// Procedures
// -----------------------------------------------------------------------------

/**
 * `GET /system_stats`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetSystemStats = Rpc.make("GetSystemStats", { success: SystemStats, error: ComfyRequestError })
  .annotate(OpenRpc.Description, "Show the ComfyUI server's version, OS and GPU memory.")
  .annotate(Tool.Readonly, true)

/**
 * `GET /object_info`, or `/object_info/{nodeClass}` for one node class.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetObjectInfo = Rpc.make("GetObjectInfo", {
  payload: {
    nodeClass: Schema.optional(Schema.String).annotate({
      description: "One node class, such as KSampler. Leave it out for every node (a large answer)."
    })
  },
  success: Schema.Record(Schema.String, NodeDefinition),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "Describe node classes: their inputs (types, ranges, choices) and outputs.")
  .annotate(Tool.Readonly, true)

/**
 * `GET /models`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ListModelFolders = Rpc.make("ListModelFolders", {
  success: Schema.Array(Schema.String),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List the model folders (checkpoints, loras, vae, ...).")
  .annotate(Tool.Readonly, true)

/**
 * `GET /models/{folder}`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ListModels = Rpc.make("ListModels", {
  payload: { folder: Schema.String.annotate({ description: "A folder from ListModelFolders, such as checkpoints" }) },
  success: Schema.Array(Schema.String),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List the model files in one folder.")
  .annotate(Tool.Readonly, true)

/**
 * `GET /embeddings`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ListEmbeddings = Rpc.make("ListEmbeddings", {
  success: Schema.Array(Schema.String),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List the textual inversion embeddings.")
  .annotate(Tool.Readonly, true)

/**
 * `POST /prompt`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const QueuePrompt = Rpc.make("QueuePrompt", {
  payload: {
    workflow: Workflow,
    front: Schema.optional(Schema.Boolean),
    promptId: Schema.optional(PromptId).annotate({
      description: "A lowercase UUID to queue the workflow under; one is generated when it is left out"
    })
  },
  success: QueuedPrompt,
  error: Schema.Union([ComfyRequestError, PromptValidationError])
})
  .annotate(
    OpenRpc.Description,
    "Queue a workflow (ComfyUI API format) and return its prompt id. Pass the same promptId when retrying, so the workflow is queued once."
  )
  .annotate(Tool.Destructive, false)

/**
 * `GET /queue`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetQueue = Rpc.make("GetQueue", { success: Queue, error: ComfyRequestError })
  .annotate(OpenRpc.Description, "Show the running prompt and the pending ones, in the order they will run.")
  .annotate(Tool.Readonly, true)

/**
 * `POST /queue { delete }`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const CancelQueued = Rpc.make("CancelQueued", {
  payload: { promptIds: Schema.Array(Schema.String) },
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "Remove pending prompts from the queue. A running prompt is not affected; use Interrupt."
  )
  .annotate(Tool.Destructive, true)

/**
 * `POST /queue { clear }`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ClearQueue = Rpc.make("ClearQueue", { error: ComfyRequestError })
  .annotate(OpenRpc.Description, "Remove every pending prompt from the queue.")
  .annotate(Tool.Destructive, true)

/**
 * `POST /interrupt`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const Interrupt = Rpc.make("Interrupt", {
  payload: {
    promptId: Schema.optional(Schema.String).annotate({
      description: "Interrupt only if this prompt is the one running. Leave it out to interrupt whatever runs."
    })
  },
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "Interrupt the running prompt.")
  .annotate(Tool.Destructive, true)

/**
 * `POST /free`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const FreeMemory = Rpc.make("FreeMemory", {
  payload: {
    unloadModels: Schema.optional(Schema.Boolean),
    freeMemory: Schema.optional(Schema.Boolean)
  },
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "Unload models and free memory once ComfyUI is idle.")
  .annotate(Tool.Destructive, true)

/**
 * `GET /history`, or `/history/{promptId}` for one prompt.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetHistory = Rpc.make("GetHistory", {
  payload: {
    promptId: Schema.optional(Schema.String),
    maxItems: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
      description: "Only the newest maxItems prompts"
    })
  },
  success: Schema.Array(HistoryEntry),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List finished prompts with their status and outputs, oldest first.")
  .annotate(Tool.Readonly, true)

/**
 * `POST /history { delete }`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const DeleteHistory = Rpc.make("DeleteHistory", {
  payload: { promptIds: Schema.Array(Schema.String) },
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "Delete prompts from the history. Their output files stay on disk.")
  .annotate(Tool.Destructive, true)

/**
 * `POST /history { clear }`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ClearHistory = Rpc.make("ClearHistory", { error: ComfyRequestError })
  .annotate(OpenRpc.Description, "Delete the whole history. Output files stay on disk.")
  .annotate(Tool.Destructive, true)

/**
 * `GET /view`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetImage = Rpc.make("GetImage", {
  payload: ImageRef,
  success: Schema.Uint8Array,
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "Download an image (or other file) that ComfyUI stored.")
  .annotate(Tool.Readonly, true)

/**
 * `POST /upload/image`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const UploadImage = Rpc.make("UploadImage", {
  payload: {
    image: Schema.Uint8Array,
    filename: Schema.String,
    subfolder: Schema.optional(Schema.String),
    type: Schema.optional(Schema.Literals(["input", "temp", "output"])),
    overwrite: Schema.optional(Schema.Boolean)
  },
  success: ImageRef,
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "Upload an image for workflows to load. Without overwrite, a different file with the same name is stored under a new name."
  )
  .annotate(Tool.Destructive, false)

/**
 * Queue a workflow and follow it to the end.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const Run = Rpc.make("Run", {
  payload: {
    workflow: Workflow,
    front: Schema.optional(Schema.Boolean),
    promptId: Schema.optional(PromptId),
    previews: Schema.optional(Schema.Boolean).annotate({ description: "Also send live preview images" })
  },
  success: RunEvent,
  error: RunErrors,
  stream: true
})
  .annotate(OpenRpc.Description, "Queue a workflow and follow it to the end: its progress, then every node's output.")
  .annotate(Tool.Destructive, false)

const templatePayload = {
  source: TemplateSource,
  settings: Schema.optional(Template.Settings).annotate({
    description: "Names, descriptions and defaults for some inputs. Every input stays settable by its address."
  })
}

/**
 * Check a workflow against the server's node classes and list what can be set
 * in it, without queueing anything.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const DescribeTemplate = Rpc.make("DescribeTemplate", {
  payload: templatePayload,
  success: Template.Description,
  error: Schema.Union(TemplateErrors)
})
  .annotate(
    OpenRpc.Description,
    "Check a workflow (given, saved in ComfyUI, or from its template gallery) against the server and list every input that can be set, with its type, range, choices and current value, and the output nodes. Reports every problem at once."
  )
  .annotate(Tool.Readonly, true)

/**
 * Set a template's values, upload its files, then run it as `Run` does.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const RunTemplate = Rpc.make("RunTemplate", {
  payload: {
    ...templatePayload,
    params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)).annotate({
      description: 'Values by input name: an address ("6.text"), a title ("Positive.text") or a name from settings'
    }),
    uploads: Schema.optional(Schema.Record(Schema.String, Upload)).annotate({
      description: "Files to upload, by the name of the input each one is for"
    }),
    randomizeSeeds: Schema.optional(Schema.Boolean).annotate({
      description: "Draw new values for the seeds that params leaves out"
    }),
    outputs: Schema.optional(Schema.Array(Schema.String)).annotate({
      description: "Run only these output nodes (by id or title) and what they depend on"
    }),
    front: Schema.optional(Schema.Boolean),
    promptId: Schema.optional(PromptId),
    previews: Schema.optional(Schema.Boolean).annotate({ description: "Also send live preview images" })
  },
  success: RunEvent,
  error: Schema.Union([...TemplateErrors, PromptValidationError, RunFailed, RunInterrupted]),
  stream: true
})
  .annotate(
    OpenRpc.Description,
    "Set inputs of a workflow by name, check every value against the server, then queue it and follow it to the end as Run does."
  )
  .annotate(Tool.Destructive, false)

const workflowPath = (description: string) => WorkflowPath.annotate({ description })

const overwrite = Schema.optional(Schema.Boolean).annotate({
  description: "Replace a workflow already at that path; when left out, a workflow there is an error"
})

/**
 * `GET /v2/userdata?path=workflows`, the workflow files only.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ListWorkflows = Rpc.make("ListWorkflows", {
  success: Schema.Array(WorkflowEntry),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List the workflows saved in ComfyUI, by their path under the workflows folder.")
  .annotate(Tool.Readonly, true)

/**
 * `GET /userdata/workflows%2F{path}`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetWorkflow = Rpc.make("GetWorkflow", {
  payload: { path: workflowPath("A path from ListWorkflows, such as portraits/fox.json") },
  success: EditorWorkflow.EditorWorkflow,
  error: Schema.Union([WorkflowNotFound, ComfyRequestError])
})
  .annotate(OpenRpc.Description, "Read a workflow saved in ComfyUI, in the editor's format.")
  .annotate(Tool.Readonly, true)

/**
 * `POST /userdata/workflows%2F{path}?overwrite=`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const SaveWorkflow = Rpc.make("SaveWorkflow", {
  payload: {
    path: workflowPath("Where to save it, such as portraits/fox.json; missing folders are made"),
    workflow: EditorWorkflow.EditorWorkflow.annotate({
      description: "The workflow in the editor's format, as GetWorkflow returns it"
    }),
    overwrite
  },
  success: WorkflowEntry,
  error: Schema.Union([WorkflowExists, ComfyRequestError])
})
  .annotate(
    OpenRpc.Description,
    "Save a workflow in the editor's format where ComfyUI's workflow browser lists it. It replaces a saved workflow only when overwrite is true."
  )
  .annotate(Tool.Destructive, true)

/**
 * `POST /userdata/workflows%2F{from}/move/workflows%2F{to}?overwrite=`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const MoveWorkflow = Rpc.make("MoveWorkflow", {
  payload: {
    from: workflowPath("A path from ListWorkflows"),
    to: workflowPath("The new path; missing folders are made"),
    overwrite
  },
  success: WorkflowEntry,
  error: Schema.Union([WorkflowNotFound, WorkflowExists, ComfyRequestError])
})
  .annotate(
    OpenRpc.Description,
    "Rename or move a saved workflow. It replaces a workflow at the new path only when overwrite is true."
  )
  .annotate(Tool.Destructive, true)

/**
 * `DELETE /userdata/workflows%2F{path}`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const DeleteWorkflow = Rpc.make("DeleteWorkflow", {
  payload: { path: workflowPath("A path from ListWorkflows") },
  error: Schema.Union([WorkflowNotFound, ComfyRequestError])
})
  .annotate(OpenRpc.Description, "Delete a saved workflow. It cannot be undone.")
  .annotate(Tool.Destructive, true)

/**
 * `GET /templates/index.json` and `GET /api/workflow_templates`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ListTemplates = Rpc.make("ListTemplates", {
  success: Schema.Array(GalleryEntry),
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "List the workflows in ComfyUI's template gallery: its own, and the examples custom nodes ship."
  )
  .annotate(Tool.Readonly, true)

/**
 * Follow a prompt that is already queued, running or finished, without
 * queueing anything.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const WatchPrompt = Rpc.make("WatchPrompt", {
  payload: {
    promptId: Schema.String,
    previews: Schema.optional(Schema.Boolean)
  },
  success: RunEvent,
  error: WatchErrors,
  stream: true
})
  .annotate(
    OpenRpc.Description,
    "Follow a queued or running prompt to the end. Detailed progress arrives only for prompts this client queued."
  )
  .annotate(Tool.Readonly, true)

/**
 * The queue now and after every change.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const QueueStatus = Rpc.make("QueueStatus", {
  success: Queue,
  error: ComfyRequestError,
  stream: true
})
  .annotate(OpenRpc.Description, "Send the queue now and again after every change.")
  .annotate(Tool.Readonly, true)

/**
 * @since 0.0.0
 * @category groups
 */
export class ComfyRpcs extends RpcGroup.make(
  GetSystemStats,
  GetObjectInfo,
  ListModelFolders,
  ListModels,
  ListEmbeddings,
  QueuePrompt,
  GetQueue,
  CancelQueued,
  ClearQueue,
  Interrupt,
  FreeMemory,
  GetHistory,
  DeleteHistory,
  ClearHistory,
  GetImage,
  UploadImage,
  Run,
  WatchPrompt,
  QueueStatus,
  DescribeTemplate,
  RunTemplate,
  ListWorkflows,
  GetWorkflow,
  SaveWorkflow,
  MoveWorkflow,
  DeleteWorkflow,
  ListTemplates
) {}
