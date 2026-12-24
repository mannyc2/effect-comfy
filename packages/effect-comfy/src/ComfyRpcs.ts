/**
 * The ComfyUI operations as one RPC contract.
 *
 * Every surface (the in-process client, the CLI, the MCP server, the host a
 * frontend talks to) is derived from this group, so an operation is defined
 * once: its payload, success, error, description and MCP hints.
 *
 * This module holds the contract only; `ComfySchema` holds the values and
 * `ComfyError` the errors it is written in. `ComfyHandlers` implements it
 * against a ComfyUI server; `RpcCli` and `RpcMcp` turn it into a CLI and MCP
 * tools.
 *
 * @since 0.0.0
 */
import { Schema } from "effect"
import { Tool } from "effect/ai"
import { OpenRpc, Rpc, RpcGroup } from "effect/rpc"
import {
  FolderType,
  GalleryEntry,
  HistoryEntry,
  ImageChannel,
  ImageRef,
  JobDetail,
  JobSortBy,
  JobsPage,
  JobStatus,
  LogEntry,
  ModelMetadata,
  NewPromptId,
  NodeReplacements,
  NodeSearchResult,
  PromptId,
  Queue,
  Queued,
  RunEvent,
  ServerFeatures,
  SortOrder,
  SystemStats,
  TemplateSource,
  Upload,
  WorkflowEntry,
  WorkflowPath
} from "./ComfySchema.ts"
import {
  ComfyRequestError,
  ModelMetadataNotFound,
  PromptNotFound,
  PromptValidationError,
  RunFailed,
  RunInterrupted,
  WorkflowExists,
  WorkflowNotFound
} from "./ComfyError.ts"
import { ServerEvent } from "./ComfyEvents.ts"
import { ObjectInfo } from "./workflow/NodeSpec.ts"
import { ApiWorkflow } from "./workflow/ApiWorkflow.ts"
import * as EditorWorkflow from "./workflow/EditorWorkflow.ts"
import * as Template from "./workflow/Template.ts"

/**
 * How a run can fail, as `Run` declares it: the `error` of a procedure of
 * your own that runs a workflow.
 *
 * @since 0.0.5
 * @category errors
 */
export const RunErrors = Schema.Union([
  ComfyRequestError,
  PromptValidationError,
  PromptNotFound,
  RunFailed,
  RunInterrupted
])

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
 * `GET /features`: the server's feature flags, which differ from one server
 * to the next, so a pool of several asks for a backend to be named.
 *
 * @since 0.0.4
 * @category rpcs
 */
export const GetFeatures = Rpc.make("GetFeatures", { success: ServerFeatures, error: ComfyRequestError })
  .annotate(
    OpenRpc.Description,
    "Show the ComfyUI server's feature flags: what it supports (supports_preview_metadata, node_replacements, ...) and how it is set up (max_upload_size in bytes, ...), under ComfyUI's names."
  )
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
  success: ObjectInfo,
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "Describe node classes: their inputs (types, ranges, choices) and outputs.")
  .annotate(Tool.Readonly, true)

/**
 * Summarizes and filters ComfyUI's node classes (`GET /object_info`) without
 * sending the full multi-megabyte schema payload. Use `GetObjectInfo` with a
 * single `nodeClass` to inspect full input specs for a match.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const SearchNodes = Rpc.make("SearchNodes", {
  payload: {
    query: Schema.optional(Schema.String).annotate({
      description: "Case-insensitive substring matched against node name, display name, category, and description"
    }),
    category: Schema.optional(Schema.String).annotate({
      description: "Filter to nodes whose category starts with this prefix (case-insensitive)"
    }),
    outputOnly: Schema.optional(Schema.Boolean).annotate({
      description: "When true, return only output nodes (SaveImage, PreviewImage, etc.)"
    }),
    limit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
      description: "Maximum number of matching nodes to return (defaults to 50)"
    })
  },
  success: NodeSearchResult,
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "Search and summarize available ComfyUI node classes without fetching the full /object_info document. Follow up with GetObjectInfo({ nodeClass }) for full input details."
  )
  .annotate(Tool.Readonly, true)

/**
 * `GET /node_replacements`: the classes ComfyUI renamed or retired, and what
 * to use instead. A server without the route, older than node replacements,
 * replaces no class, so its answer is empty, not an error; its feature flags
 * (`GetFeatures`) say which it is (`node_replacements`).
 *
 * @since 0.0.4
 * @category rpcs
 */
export const GetNodeReplacements = Rpc.make("GetNodeReplacements", {
  success: NodeReplacements,
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "List the node classes ComfyUI renamed or retired, by old class, each with the class to use instead and how its inputs, widget values and outputs carry over. ComfyUI itself applies the first one to a queued workflow that uses an old class it lacks, when it has the new class. Empty on servers too old to replace nodes."
  )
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
 * `GET /view_metadata/{folder}?filename=`: the `__metadata__` of a
 * `.safetensors` model file's header. ComfyUI answers 404 for every reason it
 * has none; `ModelMetadataNotFound` says which.
 *
 * @since 0.0.4
 * @category rpcs
 */
export const GetModelMetadata = Rpc.make("GetModelMetadata", {
  payload: {
    folder: Schema.String.annotate({ description: "A folder from ListModelFolders, such as loras" }),
    filename: Schema.String.annotate({
      description: "A .safetensors file from ListModels for that folder, such as styles/ink.safetensors"
    })
  },
  success: ModelMetadata,
  error: Schema.Union([ModelMetadataNotFound, ComfyRequestError])
})
  .annotate(
    OpenRpc.Description,
    "Read the metadata a .safetensors model file carries in its header (__metadata__): its base model, training notes, tags and trigger words, as strings. Fails with ModelMetadataNotFound, saying whether the folder, the file or its metadata is missing."
  )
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

// Optional `POST /prompt` metadata and scheduling fields shared across QueuePrompt, Run, and RunTemplate.
const promptOptions = {
  number: Schema.optional(Schema.Finite).annotate({
    description: "Explicit queue priority number (lower numbers run sooner). ComfyUI ignores front when number is given"
  }),
  extraData: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)).annotate({
    description:
      "Extra data passed as ComfyUI's extra_data (for example extra_pnginfo to embed editor workflows, or api_key_comfy_org for partner API nodes)"
  }),
  workflowMetadata: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({
    description:
      "Key/value strings echoed by ComfyUI on prompt WebSocket messages (limited to 256 bytes serialized by ComfyUI)"
  })
}

/**
 * `POST /prompt`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const QueuePrompt = Rpc.make("QueuePrompt", {
  payload: {
    workflow: ApiWorkflow,
    front: Schema.optional(Schema.Boolean).annotate({
      description: "Queue ahead of the prompts already waiting. ComfyUI ignores it when number is given"
    }),
    promptId: Schema.optional(NewPromptId).annotate({
      description: "A lowercase UUID to queue the workflow under; one is generated when it is left out"
    }),
    outputs: Schema.optional(Schema.Array(Schema.String)).annotate({
      description: "Run only these output node ids (partial_execution_targets) and what they depend on"
    }),
    ...promptOptions
  },
  success: Queued,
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
  payload: { promptIds: Schema.Array(PromptId) },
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

// Each form of `Interrupt` refuses the other's field, so that giving both does
// not type-check. Given as `undefined` it is as good as left out.
const otherTarget = Schema.optional(Schema.Never).annotate({ message: "Give either promptId or any, not both" })

/**
 * `POST /interrupt`: stops the prompt `promptId` if it is the one running, or,
 * with `{ any: true }`, whatever runs, which may be someone else's prompt.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const Interrupt = Rpc.make("Interrupt", {
  payload: Schema.Union([
    Schema.Struct({
      promptId: PromptId.annotate({ description: "Interrupt only if this prompt is the one running" }).pipe(
        Schema.annotateKey({ messageMissingKey: "Give promptId, or any to interrupt whatever runs" })
      ),
      any: otherTarget
    }),
    Schema.Struct({
      any: Schema.Literal(true).annotate({
        description: "Interrupt whatever runs, which may be someone else's prompt"
      }),
      promptId: otherTarget
    })
  ]),
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "Interrupt the running prompt. Give either promptId, to stop only that prompt, or any, to stop whatever runs."
  )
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
    promptId: Schema.optional(PromptId),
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
 * `GET /api/jobs`: the jobs ComfyUI knows (queued, running, and those in its
 * history), filtered, sorted, then paged by `offset` and `limit`.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const ListJobs = Rpc.make("ListJobs", {
  payload: {
    status: Schema.optional(Schema.Array(JobStatus)).annotate({
      description: "Only jobs with one of these statuses (pending, in_progress, completed, failed, cancelled)"
    }),
    workflowId: Schema.optional(Schema.String).annotate({
      description: "Only jobs queued with this editor workflow id (extra_pnginfo.workflow.id)"
    }),
    sortBy: Schema.optional(JobSortBy).annotate({
      description: "Sort by created_at (the default) or execution_duration"
    }),
    sortOrder: Schema.optional(SortOrder).annotate({
      description: "Sort direction: desc (the default) or asc"
    }),
    offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
      description: "How many of the sorted jobs to skip (0 by default)"
    }),
    limit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
      description:
        "The most jobs to return. Left out, every job after offset comes back: ComfyUI keeps up to 10,000 in its history, and a pool returns those of every backend, so pass a limit"
    })
  },
  success: JobsPage,
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "List ComfyUI's jobs (pending, in_progress, completed, failed, cancelled), newest first, with offset paging, filters, and timing. Without limit it returns every job ComfyUI has (it keeps up to 10,000), across every backend in a pool, so pass limit."
  )
  .annotate(Tool.Readonly, true)

/**
 * `GET /api/jobs/{jobId}` — full details for a single job, including outputs
 * and workflow when available.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const GetJob = Rpc.make("GetJob", {
  payload: {
    jobId: PromptId.annotate({ description: "The job (prompt) id to inspect" })
  },
  success: JobDetail,
  error: Schema.Union([PromptNotFound, ComfyRequestError])
})
  .annotate(
    OpenRpc.Description,
    "Fetch full details for one ComfyUI job by id, including outputs, execution metadata, error details, and workflow."
  )
  .annotate(Tool.Readonly, true)

/**
 * `POST /history { delete }`. Deleting is a postcondition: ComfyUI skips ids
 * it does not have, so a prompt already gone, or deleted twice, is not an
 * error.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const DeleteHistory = Rpc.make("DeleteHistory", {
  payload: { promptIds: Schema.Array(PromptId) },
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "Delete prompts from the history. Ids not in the history are skipped. Their output files stay on disk."
  )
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

// What `GET /view` is asked for, the same whether it is read whole or as a stream.
const viewing = {
  ...ImageRef.fields,
  channel: Schema.optional(ImageChannel).annotate({
    description:
      'Have ComfyUI write the image anew as a PNG of its colors ("rgb") or of its alpha on black ("a"); left out, the file as stored'
  })
}

/**
 * `GET /view`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetImage = Rpc.make("GetImage", {
  payload: viewing,
  success: Schema.Uint8Array,
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "Download an image (or other file) that ComfyUI stored.")
  .annotate(Tool.Readonly, true)

/**
 * `GET /view`, as the bytes arrive, for a file too large to hold whole, such
 * as a video. Each chunk holds at most 64 KiB, whatever the transport gave,
 * so through a host each is one small message, and a host reads from ComfyUI
 * only a few chunks ahead of the caller. Stopping the stream closes the
 * request to ComfyUI. A failure before the first chunk is ComfyUI's answer, as
 * `GetImage` gives it; one after it is a download cut short.
 *
 * @since 0.0.4
 * @category rpcs
 */
export const GetImageStream = Rpc.make("GetImageStream", {
  payload: viewing,
  success: Schema.Uint8Array,
  error: ComfyRequestError,
  stream: true
})
  .annotate(
    OpenRpc.Description,
    "Download a file that ComfyUI stored as a stream of chunks of at most 64 KiB, for files too large to hold whole."
  )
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
    type: Schema.optional(FolderType),
    overwrite: Schema.optional(Schema.Boolean)
  },
  success: ImageRef,
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "Upload an image for workflows to load. Without overwrite, a different file with the same name is stored under a new name; with overwrite, it replaces that file."
  )
  .annotate(Tool.Destructive, true)

/**
 * `POST /upload/mask`: ComfyUI stores the original image that `originalRef`
 * names, with the mask's alpha. When that original is missing, or of a folder
 * type ComfyUI does not have, it writes nothing and still answers with the
 * reference.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const UploadMask = Rpc.make("UploadMask", {
  payload: {
    image: Schema.Uint8Array,
    filename: Schema.String,
    originalRef: ImageRef.annotate({
      description: "The existing image on ComfyUI that this mask applies to"
    }),
    subfolder: Schema.optional(Schema.String),
    type: Schema.optional(FolderType),
    overwrite: Schema.optional(Schema.Boolean)
  },
  success: ImageRef,
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    "Upload a mask for an image already on ComfyUI (POST /upload/mask). ComfyUI stores the original image with the mask's alpha, not the mask itself, and returns the stored file reference. When the original is missing or of a folder type ComfyUI does not have, it writes nothing but still answers with the reference, so the reference does not prove the file exists. Without overwrite, a different file with the same name is stored under a new name; with overwrite, it replaces that file."
  )
  .annotate(Tool.Destructive, true)

// How a run is queued and followed, the same for a workflow and a template.
const queueing = {
  front: Schema.optional(Schema.Boolean).annotate({
    description: "Queue ahead of the prompts already waiting. ComfyUI ignores it when number is given"
  }),
  promptId: Schema.optional(NewPromptId).annotate({
    description:
      "A lowercase UUID to run the workflow under; one is generated when it is left out. When ComfyUI already has a prompt with this id, as on a retry, that prompt is followed instead of queued again: a queued or running one to its end, a finished one to how it ended. One that was interrupted is queued again under this id; one that failed fails again, so run it again with a new id"
  }),
  previews: Schema.optional(Schema.Boolean).annotate({ description: "Also send live preview images" }),
  ...promptOptions
}

/**
 * Queue a workflow and follow it to the end.
 *
 * Retrying with the same `promptId` queues the workflow at most once: a
 * prompt ComfyUI already has with that id is followed instead, unless it was
 * interrupted, when it is queued again under the id. A prompt that failed
 * fails again, so a failed run needs a new id to run again.
 *
 * When the stream stops before the prompt ends, the prompt is taken off the
 * queue, or interrupted once it runs, but only a prompt this call queued, and
 * only from the moment it posted it: a prompt it found under its `promptId`
 * (another client's, or another run's) is left alone. A stream that fails
 * because ComfyUI stopped answering leaves its prompt on the server when the
 * caller can find it again, by its own `promptId` or the one `Queued`
 * reported, so a `Run` with that id can follow it to its end; without either,
 * the prompt is cancelled. Through a `ComfyHost`, a call whose connection to
 * the host drops, or that the host stops as it shuts down, counts as one
 * whose ComfyUI stopped answering; a call the client stops cancels as in
 * process. A prompt that leaves the queue without finishing
 * (another client took it off, or ComfyUI restarted) fails the stream with
 * `PromptNotFound`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const Run = Rpc.make("Run", {
  payload: {
    workflow: ApiWorkflow,
    outputs: Schema.optional(Schema.Array(Schema.String)).annotate({
      description: "Run only these output node ids (partial_execution_targets) and what they depend on"
    }),
    ...queueing
  },
  success: RunEvent,
  error: RunErrors,
  stream: true
})
  .annotate(
    OpenRpc.Description,
    "Queue a workflow and follow it to the end: its progress, then every node's output. Pass the same promptId when retrying, so the workflow is queued at most once. Stopping early cancels a prompt this call queued, never one it found under its promptId."
  )
  .annotate(Tool.Destructive, false)

const templatePayload = {
  source: TemplateSource,
  settings: Schema.optional(Template.Settings).annotate({
    description: "Names, descriptions and defaults for some inputs. Every input stays settable by its address."
  })
}

/**
 * Check a workflow against the server's node classes and list what can be set
 * in it, without queueing anything. An input named in `uploading` is not
 * checked against the files the server has, as `RunTemplate` does not check
 * one it is given a file for.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const DescribeTemplate = Rpc.make("DescribeTemplate", {
  payload: {
    ...templatePayload,
    uploading: Schema.optional(Schema.Array(Schema.String)).annotate({
      description:
        "Names of the inputs a file will be uploaded for, as RunTemplate's uploads names them; their values are not checked against the files the server has"
    })
  },
  success: Template.Description,
  error: Schema.Union(TemplateErrors)
})
  .annotate(
    OpenRpc.Description,
    "Check a workflow (given, saved in ComfyUI, or from its template gallery) against the server and list every input that can be set, with its type, range, choices and current value, and the output nodes. Reports every problem at once."
  )
  .annotate(Tool.Readonly, true)

/**
 * Set a template's values, upload its files, then run it as `Run` does. An
 * input given a file is not checked against the files the server has, so a
 * workflow saved where it held another image runs once one is uploaded for
 * it. The files are uploaded only when the workflow is queued: a retry whose
 * `promptId` ComfyUI already has uploads nothing again, unless that prompt
 * was interrupted and is queued again.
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
    ...queueing
  },
  success: RunEvent,
  error: Schema.Union([...TemplateErrors, PromptValidationError, PromptNotFound, RunFailed, RunInterrupted]),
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
 * `DELETE /userdata/workflows%2F{path}`. A path with no workflow fails with
 * `WorkflowNotFound`, also when it was just deleted: a caller who mistyped
 * the path learns that nothing was deleted. Catch it to delete idempotently.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const DeleteWorkflow = Rpc.make("DeleteWorkflow", {
  payload: { path: workflowPath("A path from ListWorkflows") },
  error: Schema.Union([WorkflowNotFound, ComfyRequestError])
})
  .annotate(
    OpenRpc.Description,
    "Delete a saved workflow. It cannot be undone. Fails with WorkflowNotFound when there is no workflow at the path."
  )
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
    promptId: PromptId,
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
 * Every decoded WebSocket event ComfyUI sends to this connection, a custom
 * node's own messages included (`ServerEvent.Other`), but for its log, which
 * `SubscribeLogs` gives, and preview images (`Preview` and
 * `UnlabeledPreview`), unless `previews` is true.
 *
 * @since 0.0.2
 * @category rpcs
 */
export const Events = Rpc.make("Events", {
  payload: {
    previews: Schema.optional(Schema.Boolean).annotate({ description: "Also send live preview images" })
  },
  success: ServerEvent,
  error: ComfyRequestError,
  stream: true
})
  .annotate(OpenRpc.Description, "Stream every WebSocket event ComfyUI sends to this connection.")
  .annotate(Tool.Readonly, true)

/**
 * What ComfyUI writes to its console, from now on: the stream subscribes
 * this connection to ComfyUI's log as it starts (`PATCH
 * /internal/logs/subscribe`), and unsubscribes when the last such stream on
 * the connection ends or is interrupted. With `backlog`, it starts with the
 * writes ComfyUI still holds (`GET /internal/logs/raw`, its last 300 by
 * default). What ComfyUI writes while the WebSocket is down is lost.
 *
 * The log holds what ComfyUI prints: the prompts it runs, the paths of its
 * files and models, the errors of custom nodes. A `MultiHost` guards this
 * procedure with `HostGuards.AdminBearerToken`, so with `cluster.adminToken`
 * set only that token reads the log, and a pool of several backends asks for
 * one to be named, as each has a log of its own. A `ComfyHost` has one token,
 * which gives its callers every procedure.
 *
 * @since 0.0.4
 * @category rpcs
 */
export const SubscribeLogs = Rpc.make("SubscribeLogs", {
  payload: {
    backlog: Schema.optional(Schema.Boolean).annotate({
      description: "Start with the writes ComfyUI still holds (its last 300 by default), then follow"
    })
  },
  success: LogEntry,
  error: ComfyRequestError,
  stream: true
})
  .annotate(
    OpenRpc.Description,
    "Stream what ComfyUI writes to its console, as it writes it, in pieces: each with ComfyUI's local time and the text, ANSI colors and newlines included. The log can hold prompts and file paths, so a MultiHost serves it only with its admin token."
  )
  .annotate(Tool.Readonly, true)

/**
 * Keys invalidated through Effect's `Reactivity` service when write procedures
 * succeed. Frontends (`AtomRpc`, Effect UI queries) can subscribe to these keys
 * to refresh automatically after mutations.
 *
 * @since 0.0.2
 * @category constants
 */
export const ReactivityKeys = {
  queue: "comfy/queue",
  history: "comfy/history",
  workflows: "comfy/workflows",
  systemStats: "comfy/systemStats",
  objectInfo: "comfy/objectInfo"
} as const

/**
 * @since 0.0.0
 * @category groups
 */
export class ComfyRpcs extends RpcGroup.make(
  GetSystemStats,
  GetFeatures,
  GetObjectInfo,
  SearchNodes,
  GetNodeReplacements,
  ListModelFolders,
  ListModels,
  GetModelMetadata,
  ListEmbeddings,
  QueuePrompt,
  GetQueue,
  CancelQueued,
  ClearQueue,
  Interrupt,
  FreeMemory,
  GetHistory,
  ListJobs,
  GetJob,
  DeleteHistory,
  ClearHistory,
  GetImage,
  GetImageStream,
  UploadImage,
  UploadMask,
  Run,
  WatchPrompt,
  QueueStatus,
  Events,
  SubscribeLogs,
  DescribeTemplate,
  RunTemplate,
  ListWorkflows,
  GetWorkflow,
  SaveWorkflow,
  MoveWorkflow,
  DeleteWorkflow,
  ListTemplates
) {}
