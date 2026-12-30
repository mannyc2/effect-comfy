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
import { Record, Schema, String } from "effect"
import { Tool } from "effect/ai"
import { OpenRpc, Rpc, RpcGroup } from "effect/rpc"
import {
  Asset,
  AssetHash,
  AssetId,
  AssetSortBy,
  AssetsPage,
  AssetTag,
  AssetTagsAdded,
  AssetTagsPage,
  AssetTagsRemoved,
  CreatedAsset,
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
  TagCount,
  TagSortBy,
  TemplateSource,
  Upload,
  WorkflowEntry,
  WorkflowPath
} from "./ComfySchema.ts"
import {
  AssetBlobNotFound,
  AssetFileMissing,
  AssetNotFound,
  AssetRefused,
  AssetsDisabled,
  ComfyRequestError,
  ModelMetadataNotFound,
  NodeSlotNotFound,
  PromptNotFound,
  PromptValidationError,
  RunFailed,
  RunInterrupted,
  WorkflowExists,
  WorkflowNotFound
} from "./ComfyError.ts"
import { ServerEvent } from "./ComfyEvents.ts"
import { access } from "./internal/access.ts"
import { checkedByHandler, GivenRecord, JsonRecord } from "./internal/jsonValue.ts"
import { ObjectInfo } from "./workflow/NodeSpec.ts"
import { ApiWorkflow } from "./workflow/ApiWorkflow.ts"
import * as EditorWorkflow from "./workflow/EditorWorkflow.ts"
import * as NodeSuggestions from "./workflow/NodeSuggestions.ts"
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
  PromptValidationError,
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
 * `GET /api/system_stats`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetSystemStats = Rpc.make("GetSystemStats", { success: SystemStats, error: ComfyRequestError })
  .annotate(OpenRpc.Description, "Show the ComfyUI server's version, OS and GPU memory.")
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/features`: the server's feature flags, which differ from one server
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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/object_info`, or `/object_info/{nodeClass}` for one node class. The
 * answer is empty when the server does not have that class. Since 0.0.8 it is
 * empty too when the class's definition fails there, for which ComfyUI
 * answers 500 each time, and leaves the class out of the answer for all.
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
  .annotate(
    OpenRpc.Description,
    "Describe node classes: their inputs (types, ranges, choices) and outputs. Empty for a node class the server does not have, or whose definition fails there."
  )
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * Summarizes and filters ComfyUI's node classes (`GET /api/object_info`) without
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
      description: "Return only output nodes (SaveImage, PreviewImage, etc.)"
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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * What to link to a node's inputs and outputs, the likeliest first: the
 * server's classes (`GET /api/object_info`), ranked as
 * `effect-comfy/workflow`'s `NodeSuggestions` ranks them. Without `input` or
 * `output` it answers for every output, and for every input that has no widget.
 *
 * @since 0.0.8
 * @category rpcs
 */
export const SuggestNodes = Rpc.make("SuggestNodes", {
  payload: {
    nodeClass: Schema.String.annotate({ description: "The node class to link to, such as KSampler" }),
    input: Schema.optional(Schema.String).annotate({
      description: "Only what can feed this input, such as positive. One with a widget, such as seed, has to be named"
    }),
    output: Schema.optional(Schema.String).annotate({
      description: "Only what can take this output, by its name or its number, such as LATENT or 0"
    }),
    localOnly: Schema.optional(Schema.Boolean).annotate({
      description: "Leave out ComfyUI's partner nodes, which run a company's paid API in place of the server"
    }),
    limit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
      description: "Maximum number of nodes for each input and output (defaults to 5)"
    })
  },
  success: NodeSuggestions.Suggestions,
  error: Schema.Union([NodeSlotNotFound, ComfyRequestError])
})
  .annotate(
    OpenRpc.Description,
    "Suggest which nodes to link to a node's inputs and outputs, the likeliest first, each with the input or output of it to link (slot is the number for a link in the API format). seen is how many of ComfyUI's templates and of popular custom nodes link the two this way; with 0 it is known only from the types. apiNode marks a paid partner node. Follow up with GetObjectInfo({ nodeClass }) for a node's full inputs."
  )
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/node_replacements`: the classes ComfyUI renamed or retired, and what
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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/models`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ListModelFolders = Rpc.make("ListModelFolders", {
  success: Schema.Array(Schema.String),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List the model folders (checkpoints, loras, vae, ...).")
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/models/{folder}`.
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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/view_metadata/{folder}?filename=`: the `__metadata__` of a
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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/embeddings`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ListEmbeddings = Rpc.make("ListEmbeddings", {
  success: Schema.Array(Schema.String),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List the textual inversion embeddings.")
  .annotateMerge(access("user", Tool.Readonly, true))

// Optional `POST /api/prompt` metadata and scheduling fields shared across QueuePrompt, Run, and RunTemplate.
const promptOptions = {
  queueNumber: Schema.optional(Schema.Finite).annotate({
    description:
      "Explicit queue priority number (lower numbers run sooner). ComfyUI ignores front when queueNumber is given"
  }),
  extraData: Schema.optional(JsonRecord).annotate({
    description:
      "Extra data passed as ComfyUI's extra_data (for example api_key_comfy_org for partner API nodes, or extra_pnginfo for what ComfyUI writes into the files it saves: RunTemplate gives it the workflow, unless extra_pnginfo is given)"
  }),
  workflowMetadata: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({
    description:
      "Key/value strings echoed by ComfyUI on prompt WebSocket messages (limited to 256 bytes serialized by ComfyUI)"
  })
}

/**
 * `POST /api/prompt`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const QueuePrompt = Rpc.make("QueuePrompt", {
  payload: {
    workflow: checkedByHandler(ApiWorkflow),
    front: Schema.optional(Schema.Boolean).annotate({
      description: "Queue ahead of the prompts already waiting. ComfyUI ignores it when queueNumber is given"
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
  .annotateMerge(access("user", Tool.Destructive, false))

/**
 * `GET /api/queue`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetQueue = Rpc.make("GetQueue", { success: Queue, error: ComfyRequestError })
  .annotate(OpenRpc.Description, "Show the running prompt and the pending ones, in the order they will run.")
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `POST /api/queue { delete }`.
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
  .annotateMerge(access("user", Tool.Destructive, true))

/**
 * `POST /api/queue { clear }`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ClearQueue = Rpc.make("ClearQueue", { error: ComfyRequestError })
  .annotate(OpenRpc.Description, "Remove every pending prompt from the queue.")
  .annotateMerge(access("user", Tool.Destructive, true))

// Each form of `Interrupt` refuses the other's field, so that giving both does
// not type-check. Given as `undefined` it is as good as left out.
const otherTarget = Schema.optional(Schema.Never).annotate({ message: "Give either promptId or any, not both" })

const noTarget = "Give promptId, or any to interrupt whatever runs"

/**
 * `POST /api/interrupt`: stops the prompt `promptId` if it is the one running, or,
 * with `{ any: true }`, whatever runs, which may be someone else's prompt.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const Interrupt = Rpc.make("Interrupt", {
  payload: Schema.Union([
    Schema.Struct({
      // ComfyUI takes an empty id for none, and would stop whatever runs.
      promptId: PromptId.check(Schema.isNonEmpty({ message: noTarget })).pipe(
        Schema.annotate({ description: "Interrupt only if this prompt is the one running" }),
        Schema.annotateKey({ messageMissingKey: noTarget })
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
  .annotateMerge(access("user", Tool.Destructive, true))

/**
 * `POST /api/free`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const FreeMemory = Rpc.make("FreeMemory", {
  payload: {
    unloadModels: Schema.optional(Schema.Boolean).annotate({
      description: "Take the models out of memory (true by default)"
    }),
    freeMemory: Schema.optional(Schema.Boolean).annotate({
      description: "Drop the outputs of nodes that ComfyUI keeps to use again (true by default)"
    })
  },
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "Unload models and free memory once ComfyUI is idle.")
  .annotateMerge(access("user", Tool.Destructive, true))

/**
 * `GET /api/history`, or `/history/{promptId}` for one prompt.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetHistory = Rpc.make("GetHistory", {
  payload: {
    promptId: Schema.optional(PromptId).annotate({ description: "Return only this prompt" }),
    maxItems: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
      description: "Return only this many of the newest prompts"
    })
  },
  success: Schema.Array(HistoryEntry),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List finished prompts with their status and outputs, oldest first.")
  .annotateMerge(access("user", Tool.Readonly, true))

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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/jobs/{jobId}` — full details for a single job, including outputs
 * and workflow when available.
 *
 * @since 0.0.3
 * @category rpcs
 */
export const GetJob = Rpc.make("GetJob", {
  payload: {
    promptId: PromptId.annotate({ description: "The prompt whose job to inspect: a job's id is its prompt's" })
  },
  success: JobDetail,
  error: Schema.Union([PromptNotFound, ComfyRequestError])
})
  .annotate(
    OpenRpc.Description,
    "Fetch full details for one ComfyUI job by id, including outputs, execution metadata, error details, and workflow."
  )
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `POST /api/history { delete }`. Deleting is a postcondition: ComfyUI skips ids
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
  .annotateMerge(access("user", Tool.Destructive, true))

/**
 * `POST /api/history { clear }`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ClearHistory = Rpc.make("ClearHistory", { error: ComfyRequestError })
  .annotate(OpenRpc.Description, "Delete the whole history. Output files stay on disk.")
  .annotateMerge(access("user", Tool.Destructive, true))

// What `GET /api/view` is asked for, the same whether it is read whole or as a stream.
const viewing = {
  filename: Schema.String,
  subfolder: Schema.String,
  type: FolderType,
  backend: Schema.optional(Schema.String).annotate({
    description:
      "The backend of a pool to read the file from: `backend` of the file in a run's outputs. Several backends can each have made a file of one name"
  }),
  channel: Schema.optional(ImageChannel).annotate({
    description:
      'Have ComfyUI write the image anew as a PNG of its colors ("rgb") or of its alpha on black ("a"); left out, the file as stored'
  })
}

/**
 * `GET /api/view`.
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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/view`, as the bytes arrive, for a file too large to hold whole, such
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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `POST /api/upload/image`.
 *
 * A folder in `filename` (`masks/cat.png`) is taken as one in `subfolder`, and
 * the answer has it there (since 0.0.12). ComfyUI itself keeps it in the name,
 * under which `GetImage` does not find the file.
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
  .annotateMerge(access("user", Tool.Destructive, true))

/**
 * `POST /api/upload/mask`: ComfyUI stores the original image that `originalRef`
 * names, with the mask's alpha. Without that original it stores nothing and
 * answers as if it had, so the original is asked for first: when it is missing,
 * this fails with its 404.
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
    "Upload a mask for an image already on ComfyUI (POST /api/upload/mask). ComfyUI stores the original image with the mask's alpha, not the mask itself, and returns the stored file reference. Fails with status 404 when ComfyUI does not have the original. Without overwrite, a different file with the same name is stored under a new name; with overwrite, it replaces that file."
  )
  .annotateMerge(access("user", Tool.Destructive, true))

// What every asset procedure can fail with, whatever it asks about.
const AssetErrors = [AssetsDisabled, AssetRefused, ComfyRequestError] as const

const offset = Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))

// ComfyUI splits these lists at the commas, so it cannot look for a tag with
// one, and takes at most 100 tags in each.
const filterTags = Schema.optional(
  Schema.Array(
    AssetTag.check(
      Schema.makeFilter((tag) => !String.includes(tag, ","), {
        expected: "a tag without a comma, which ComfyUI cannot filter by"
      })
    )
  ).check(Schema.isMaxLength(100))
)

const assetId = AssetId.annotate({ description: "An asset's id, from ListAssets" })

const changedTags = Schema.NonEmptyArray(AssetTag)

// How a caller describes an asset it makes or changes.
const describing = {
  userMetadata: Schema.optional(JsonRecord).annotate({
    description: "A JSON object of your own to keep with the asset"
  }),
  previewId: Schema.optional(AssetId).annotate({ description: "The asset to show as this one's preview" })
}

/**
 * `GET /api/assets`: a page of ComfyUI's records of the files it has. Its
 * Assets API is off unless ComfyUI was started with `--enable-assets`, and
 * every asset procedure then fails with `AssetsDisabled`.
 *
 * Page with `after`, given the last page's `nextCursor`, so an asset added or
 * deleted meanwhile neither repeats nor hides another; with `offset` it can,
 * but only `offset` pages a list sorted by `last_access_time`.
 *
 * Each backend of a pool has records of its own. Over several, the first page
 * is merged and has no cursor; past it, name a backend.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const ListAssets = Rpc.make("ListAssets", {
  payload: {
    tagsAll: filterTags.annotate({ description: "Only assets with every one of these tags, such as input" }),
    tagsAny: filterTags.annotate({ description: "Only assets with at least one of these tags" }),
    tagsNone: filterTags.annotate({ description: "Only assets with none of these tags" }),
    nameContains: Schema.optional(Schema.String).annotate({
      description: "Only assets whose name contains this text, in any case"
    }),
    sortBy: Schema.optional(AssetSortBy).annotate({ description: "Sort by created_at (the default) or another field" }),
    sortOrder: Schema.optional(SortOrder).annotate({ description: "Sort direction: desc (the default) or asc" }),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))).annotate({
      description: "The most assets to return, up to 500 (20 by default)"
    }),
    offset: offset.annotate({
      description: "How many of the sorted assets to skip (0 by default); ignored when after is given"
    }),
    after: Schema.optional(Schema.String).annotate({
      description: "The nextCursor of the page before, asked with the same sortBy and sortOrder"
    })
  },
  success: AssetsPage,
  error: Schema.Union(AssetErrors)
})
  .annotate(
    OpenRpc.Description,
    "List ComfyUI's assets: its records of the inputs, outputs and models it has, newest first, filtered by tag and name. Needs a ComfyUI started with --enable-assets."
  )
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/assets/{id}`.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const GetAsset = Rpc.make("GetAsset", {
  payload: { id: assetId },
  success: Asset,
  error: Schema.Union([AssetNotFound, ...AssetErrors])
})
  .annotate(OpenRpc.Description, "Read one asset's record: its name, tags, hash, size, MIME type and metadata.")
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/assets/{id}/content`, held whole. For a large file, use
 * `GetAssetContentStream`.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const GetAssetContent = Rpc.make("GetAssetContent", {
  payload: { id: assetId },
  success: Schema.Uint8Array,
  error: Schema.Union([AssetNotFound, AssetFileMissing, ...AssetErrors])
})
  .annotate(OpenRpc.Description, "Download an asset's file.")
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/assets/{id}/content` as chunks of at most 64 KiB, in order, as
 * `GetImageStream` sends a file: ComfyUI's answer is never held whole, and
 * stopping the stream aborts the request. An error before the first chunk is
 * the one `GetAssetContent` gives; one after it is a download cut short.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const GetAssetContentStream = Rpc.make("GetAssetContentStream", {
  payload: { id: assetId },
  success: Schema.Uint8Array,
  error: Schema.Union([AssetNotFound, AssetFileMissing, ...AssetErrors]),
  stream: true
})
  .annotate(
    OpenRpc.Description,
    "Download an asset's file as a stream of chunks of at most 64 KiB, for files too large to hold whole."
  )
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `HEAD /api/assets/hash/{hash}`: whether ComfyUI has a file with these bytes,
 * so an upload can be spared. A file it has not hashed yet counts as not
 * there. `CreateAssetFromHash` then makes an asset of it, on a ComfyUI that
 * also has `--enable-asset-hashing`.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const HasAssetHash = Rpc.make("HasAssetHash", {
  payload: { hash: AssetHash.annotate({ description: "blake3: and the file's BLAKE3 digest in lowercase hex" }) },
  success: Schema.Boolean,
  error: Schema.Union(AssetErrors)
})
  .annotate(OpenRpc.Description, "Check whether ComfyUI already has a file with this BLAKE3 hash.")
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `POST /api/assets` with a file. ComfyUI stores new bytes once, under their
 * hash, in the folder the tags name; bytes it already has stay where they
 * are, and the new asset is that file. `ComfySchema.assetFile` says where.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const UploadAsset = Rpc.make("UploadAsset", {
  payload: {
    content: Schema.Uint8Array,
    filename: Schema.String.annotate({ description: "The file's name; ComfyUI keeps its extension" }),
    tags: Schema.Array(AssetTag).annotate({
      description:
        "Exactly one of input, output and models, the folder to store it in, and any tags of your own. models also needs one model_type:<folder>, such as model_type:loras"
    }),
    name: Schema.optional(Schema.String).annotate({
      description: "The asset's name, up to 512 characters; the filename when left out"
    }),
    hash: Schema.optional(AssetHash).annotate({
      description: "The hash the bytes must have; ComfyUI refuses the upload when they do not"
    }),
    mimeType: Schema.optional(Schema.String).annotate({
      description:
        "The file's MIME type. When left out, ComfyUI guesses it from the file's name, but gives none to bytes it already had"
    }),
    ...describing
  },
  success: CreatedAsset,
  error: Schema.Union(AssetErrors)
})
  .annotate(
    OpenRpc.Description,
    "Upload a file and record it as an asset, with a name, tags and metadata. ComfyUI stores the same bytes only once, and never replaces a file."
  )
  .annotateMerge(access("user", Tool.Destructive, false))

/**
 * `POST /api/assets/from-hash`: a new asset of a file ComfyUI already has,
 * without sending its bytes. ComfyUI does this only when it was started with
 * `--enable-asset-hashing` too, and fails with `AssetsDisabled` otherwise;
 * `UploadAsset` works either way.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const CreateAssetFromHash = Rpc.make("CreateAssetFromHash", {
  payload: {
    hash: AssetHash.annotate({ description: "blake3: and the file's BLAKE3 digest in lowercase hex" }),
    name: Schema.optional(Schema.String).annotate({ description: "The asset's name; the digest when left out" }),
    tags: Schema.optional(Schema.Array(AssetTag)).annotate({
      description: "Tags of your own. They do not move the file, so they need not name a folder"
    }),
    mimeType: Schema.optional(Schema.String).annotate({
      description: "The file's MIME type; the asset has none when it is left out"
    }),
    ...describing
  },
  success: CreatedAsset,
  error: Schema.Union([AssetBlobNotFound, ...AssetErrors])
})
  .annotate(
    OpenRpc.Description,
    "Make a new asset of a file ComfyUI already has, by its BLAKE3 hash, without uploading it. Fails with AssetBlobNotFound when ComfyUI has no such file. Needs a ComfyUI started with --enable-assets and --enable-asset-hashing."
  )
  .annotateMerge(access("user", Tool.Destructive, false))

/**
 * `PUT /api/assets/{id}`. It changes only what it is given, but replaces
 * `userMetadata` whole. ComfyUI has no way to clear a preview, and tags are
 * changed with `AddAssetTags` and `RemoveAssetTags`.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const UpdateAsset = Rpc.make("UpdateAsset", {
  payload: {
    id: assetId,
    name: Schema.optional(Schema.String).annotate({
      description: "A new name for the record; the file keeps its own"
    }),
    ...describing
  },
  success: Asset,
  error: Schema.Union([AssetNotFound, ...AssetErrors])
})
  .annotate(
    OpenRpc.Description,
    "Change an asset's name, user metadata or preview. Give at least one; userMetadata replaces what was there."
  )
  .annotateMerge(access("user", Tool.Destructive, true))

/**
 * `DELETE /api/assets/{id}`: the record only. The file stays on ComfyUI's
 * disk, where `CreateAssetFromHash` still finds it.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const DeleteAsset = Rpc.make("DeleteAsset", {
  payload: { id: assetId },
  error: Schema.Union([AssetNotFound, ...AssetErrors])
})
  .annotate(
    OpenRpc.Description,
    "Delete an asset's record, with its name, tags and metadata. It cannot be undone. The file itself stays on ComfyUI's disk."
  )
  .annotateMerge(access("user", Tool.Destructive, true))

/**
 * `GET /api/tags`. Over several backends of a pool, a tag's count is the sum
 * of theirs.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const ListAssetTags = Rpc.make("ListAssetTags", {
  payload: {
    prefix: Schema.optional(AssetTag.check(Schema.isMaxLength(256))).annotate({
      description: "Only tags that start with this text; case counts"
    }),
    includeUnused: Schema.optional(Schema.Boolean).annotate({
      description: "Also list the tags no asset has (true by default)"
    }),
    sortBy: Schema.optional(TagSortBy).annotate({
      description: "count_desc (the default), the most used first, or name_asc"
    }),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))).annotate({
      description: "The most tags to return, up to 1000 (100 by default)"
    }),
    offset: offset.annotate({ description: "How many of the sorted tags to skip (0 by default)" })
  },
  success: AssetTagsPage,
  error: Schema.Union(AssetErrors)
})
  .annotate(OpenRpc.Description, "List the tags of ComfyUI's assets, and how many assets have each.")
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/assets/tags/refine`: tag counts on the assets matching a tag or
 * name filter, most used first (ties broken by tag name). Over several
 * backends of a pool, each backend is asked for up to 1000 matching tags and
 * their counts are summed before applying `limit`.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const RefineAssetTags = Rpc.make("RefineAssetTags", {
  payload: {
    tagsAll: filterTags.annotate({ description: "Only count tags on assets with every one of these tags" }),
    tagsAny: filterTags.annotate({ description: "Only count tags on assets with at least one of these tags" }),
    tagsNone: filterTags.annotate({ description: "Only count tags on assets with none of these tags" }),
    nameContains: Schema.optional(Schema.String).annotate({
      description: "Only count tags on assets whose name contains this text, in any case"
    }),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))).annotate({
      description: "The most tags to return, up to 1000 (100 by default)"
    })
  },
  success: Schema.Array(TagCount),
  error: Schema.Union(AssetErrors)
})
  .annotate(
    OpenRpc.Description,
    "Count tags on the assets matching a tag or name filter, most used first, for narrowing an asset search."
  )
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `POST /api/assets/{id}/tags`.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const AddAssetTags = Rpc.make("AddAssetTags", {
  payload: { id: assetId, tags: changedTags.annotate({ description: "The tags to add" }) },
  success: AssetTagsAdded,
  error: Schema.Union([AssetNotFound, ...AssetErrors])
})
  .annotate(OpenRpc.Description, "Add tags to an asset. Tags it already has stay as they are.")
  .annotateMerge(access("user", Tool.Destructive, false))

/**
 * `DELETE /api/assets/{id}/tags`. Tags ComfyUI has as its own stay, listed as
 * `protected`; those for where a file is (`output`) can go like any other.
 *
 * @since 0.0.5
 * @category rpcs
 */
export const RemoveAssetTags = Rpc.make("RemoveAssetTags", {
  payload: { id: assetId, tags: changedTags.annotate({ description: "The tags to remove" }) },
  success: AssetTagsRemoved,
  error: Schema.Union([AssetNotFound, ...AssetErrors])
})
  .annotate(OpenRpc.Description, "Remove tags from an asset. Tags that ComfyUI protects stay.")
  .annotateMerge(access("user", Tool.Destructive, true))

// How a run is queued and followed, the same for a workflow and a template.
const queueing = {
  front: Schema.optional(Schema.Boolean).annotate({
    description: "Queue ahead of the prompts already waiting. ComfyUI ignores it when queueNumber is given"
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
 * interrupted, when it is queued again under the id. Made again right after it
 * was stopped, a run first waits until ComfyUI has let go of the old prompt,
 * which can take as long as loading a model. A prompt that failed
 * fails again, so a failed run needs a new id to run again. That holds for
 * calls made at once through one client, `ComfyHost` or pool too: the second
 * follows the prompt the first queued, and ends with it if the first is
 * stopped. ComfyUI itself queues an id as often as it is sent, so clients in
 * separate processes that share a ComfyUI can still queue one twice when they
 * send it at the same moment. Put one `ComfyHost` or pool in front of it there.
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
    workflow: checkedByHandler(ApiWorkflow),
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
  .annotateMerge(access("user", Tool.Destructive, false))

const templatePayload = {
  source: TemplateSource,
  settings: Schema.optional(Template.Settings).annotate({
    description: "Names, descriptions and defaults for some inputs. Every input stays settable by its address."
  })
}

/**
 * Check a workflow against the server's node classes and list what can be set
 * in it, without queueing anything. What an input named in `replacing` (since
 * 0.0.14) or `uploading` holds is not checked, and with `outputs` only what
 * those output nodes need is, as in a `RunTemplate` given values and files for
 * the same inputs, and the same outputs.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const DescribeTemplate = Rpc.make("DescribeTemplate", {
  payload: {
    ...templatePayload,
    replacing: Schema.optional(Schema.Array(Schema.String)).annotate({
      description:
        "Names of the inputs a value will be given for, as RunTemplate's params names them; the values they have now are not checked"
    }),
    uploading: Schema.optional(Schema.Array(Schema.String)).annotate({
      description:
        "Names of the inputs a file will be uploaded for, as RunTemplate's uploads names them; their values are not checked against the files the server has"
    }),
    outputs: Schema.optional(Schema.Array(Schema.String)).annotate({
      description:
        "The output nodes a run will ask for, as RunTemplate's outputs names them; only what those need is checked. The answer still lists every input and output node"
    })
  },
  success: Template.Description,
  error: Schema.Union(TemplateErrors)
})
  .annotate(
    OpenRpc.Description,
    "Check a workflow (given, saved in ComfyUI, or from its template gallery) against the server and list every input that can be set, with its type, range, choices and current value, and the output nodes. Reports every problem at once."
  )
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * Set a template's values, upload its files, then run it as `Run` does. What the
 * workflow holds in an input that `uploads`, or since 0.0.14 `params`, replaces
 * is not checked, so one saved where it had another image or model runs with
 * yours. The files are uploaded only when the workflow is queued: a retry whose
 * `promptId` ComfyUI already has uploads nothing again, unless that prompt was
 * interrupted and is queued again.
 *
 * The files that ComfyUI saves open in its editor as they were made: a workflow
 * in the editor's format goes along with the prompt, its notes and groups
 * included, with the values that run (`EditorWorkflow.withValues`). Give
 * `extraData.extra_pnginfo` to choose what goes into the files instead, `{}` for
 * nothing beside the prompt. A workflow that cannot hold the values is left out.
 *
 * With `withWorkflow`, the `Queued` event carries the workflow as it was
 * queued: converted, with the values set, the seeds drawn and the names
 * ComfyUI gave the uploads. It is there only when this call queued the prompt,
 * not when it found one under its `promptId`. A group of your own that serves
 * `RunTemplate` to callers who must not read a saved workflow has to refuse
 * it, as it has to leave out `GetWorkflow`, `GetJob` and `DescribeTemplate`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const RunTemplate = Rpc.make("RunTemplate", {
  payload: {
    ...templatePayload,
    params: Schema.optional(GivenRecord).annotate({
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
    withWorkflow: Schema.optional(Schema.Boolean).annotate({
      description: "Send the workflow as it was queued, in the API format, with the Queued event"
    }),
    ...queueing
  },
  success: RunEvent,
  error: Schema.Union([...TemplateErrors, PromptNotFound, RunFailed, RunInterrupted]),
  stream: true
})
  .annotate(
    OpenRpc.Description,
    "Set inputs of a workflow by name, check every value against the server, then queue it and follow it to the end as Run does."
  )
  .annotateMerge(access("user", Tool.Destructive, false))

const workflowPath = (description: string) => WorkflowPath.annotate({ description })

const overwrite = Schema.optional(Schema.Boolean).annotate({
  description: "Replace a workflow already at that path; when left out, a workflow there is an error"
})

/**
 * `GET /api/v2/userdata?path=workflows`, the workflow files only.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const ListWorkflows = Rpc.make("ListWorkflows", {
  success: Schema.Array(WorkflowEntry),
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "List the workflows saved in ComfyUI, by their path under the workflows folder.")
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `GET /api/userdata/workflows%2F{path}`.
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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * `POST /api/userdata/workflows%2F{path}?overwrite=`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const SaveWorkflow = Rpc.make("SaveWorkflow", {
  payload: {
    path: workflowPath("Where to save it, such as portraits/fox.json; missing folders are made"),
    workflow: checkedByHandler(EditorWorkflow.EditorWorkflow).annotate({
      description: "The workflow in the editor's format, as GetWorkflow returns it"
    }),
    overwrite
  },
  success: WorkflowEntry,
  error: Schema.Union([WorkflowExists, PromptValidationError, ComfyRequestError])
})
  .annotate(
    OpenRpc.Description,
    "Save a workflow in the editor's format where ComfyUI's workflow browser lists it. It replaces a saved workflow only when overwrite is true."
  )
  .annotateMerge(access("user", Tool.Destructive, true))

/**
 * `POST /api/userdata/workflows%2F{from}/move/workflows%2F{to}?overwrite=`.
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
  .annotateMerge(access("user", Tool.Destructive, true))

/**
 * `DELETE /api/userdata/workflows%2F{path}`. A path with no workflow fails with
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
  .annotateMerge(access("user", Tool.Destructive, true))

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
    "List the workflows in ComfyUI's template gallery: its own, and the examples custom nodes ship. There are hundreds, so to find one for a task use SearchTemplates."
  )
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * The workflows of ComfyUI's template gallery that fit a few words, the best
 * fit first. The words are looked for in what ComfyUI says of each template
 * (its title, description, name, tags and models), and in the names of an
 * example that a custom node ships and of that node. `ListTemplates` lists
 * them all.
 *
 * @since 0.0.8
 * @category rpcs
 */
export const SearchTemplates = Rpc.make("SearchTemplates", {
  payload: {
    query: Schema.String.annotate({
      description:
        'What the workflow should do, in a few words such as "image to video", "remove background" or "lip sync", and a model\'s name if one is wanted'
    }),
    localOnly: Schema.optional(Schema.Boolean).annotate({
      description:
        "Leave out templates that use ComfyUI's partner nodes, which run a company's paid API in place of the server"
    }),
    limit: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
      description: "Maximum number of workflows to return (defaults to 10)"
    })
  },
  success: Schema.Array(GalleryEntry),
  error: ComfyRequestError
})
  .annotate(
    OpenRpc.Description,
    'Find a ready-made workflow for a task in ComfyUI\'s template gallery, the best fit first: its own templates, and the examples custom nodes ship. apiNodes marks one that uses paid partner nodes, and size is what its model files take, in bytes. For a change to a picture or video that has no template of its own, search "image edit" or "video edit", whose templates take the change as a prompt. Follow up with DescribeTemplate and RunTemplate, with { _tag: "Gallery", name, module } as the source.'
  )
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * Follow a prompt that is already queued, running or finished, without
 * queueing anything.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const WatchPrompt = Rpc.make("WatchPrompt", {
  payload: {
    promptId: PromptId.annotate({ description: "The prompt to follow, by the id that it was queued with" }),
    previews: Schema.optional(Schema.Boolean).annotate({ description: "Also send live preview images" })
  },
  success: RunEvent,
  error: WatchErrors,
  stream: true
})
  .annotate(
    OpenRpc.Description,
    "Follow a queued or running prompt to the end. Detailed progress arrives only for prompts this client queued."
  )
  .annotateMerge(access("user", Tool.Readonly, true))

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
  .annotateMerge(access("user", Tool.Readonly, true))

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
  .annotateMerge(access("user", Tool.Readonly, true))

/**
 * What ComfyUI writes to its console, from now on: the stream subscribes
 * this connection to ComfyUI's log as it starts (`PATCH
 * /internal/logs/subscribe`), and unsubscribes when the last such stream on
 * the connection ends or is interrupted. With `backlog`, it starts with the
 * writes ComfyUI still holds (`GET /internal/logs/raw`, its last 300 by
 * default). What ComfyUI writes while the WebSocket is down is lost.
 *
 * The log holds what ComfyUI prints: the prompts it runs, the paths of its
 * files and models, the errors of custom nodes. On a host with an `adminToken`
 * only that token reads it, and a pool of several backends asks for one to be
 * named, as each has a log of its own.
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
    "Stream what ComfyUI writes to its console, as it writes it, in pieces: each with ComfyUI's local time and the text, ANSI colors and newlines included. The log can hold prompts and file paths, so a host that has an admin token serves it only with that one."
  )
  .annotateMerge(access("admin", Tool.Readonly, true))

/**
 * The keys `effect-comfy` invalidates in Effect's `Reactivity`, for queries
 * (`AtomRpc`, Effect UI) to refresh by. A write invalidates the keys of what
 * it changes when it succeeds, and a run `queue`, `history`, `assets` and
 * `assetTags` when it ends.
 *
 * All of them are invalidated each time the WebSocket to ComfyUI connects:
 * what a query read before then can be out of date, as ComfyUI may have
 * restarted, or changed while nothing listened. The first stream of events
 * (`Events`, `QueueStatus`, `Run`, `WatchPrompt`) opens the socket, which then
 * stays open, or reconnects, for as long as the connection's layer lives; an
 * app that opens none hears only of its own writes. A pool invalidates them
 * all too each time one of its servers is healthy again after it was not.
 *
 * - `connection`: the connection changed, connected or not.
 * - `assets` and `assetTags`: `UpdateAsset`, `DeleteAsset` and the tag
 *   procedures invalidate `{ [assets]: [id] }`. Key a query of one asset the
 *   same way: like one keyed on `assets`, it hears of every asset and of a
 *   new connection. One keyed on `comfy/assets:<id>` alone hears only of
 *   those four on that asset, so it stays as it was when ComfyUI restarts.
 * - `models`: the model files; also when a model is uploaded.
 * - `vram`: the memory models take.
 *
 * @since 0.0.2
 * @category constants
 */
export const ReactivityKeys = {
  queue: "comfy/queue",
  history: "comfy/history",
  workflows: "comfy/workflows",
  systemStats: "comfy/systemStats",
  objectInfo: "comfy/objectInfo",
  connection: "comfy/connection",
  assets: "comfy/assets",
  assetTags: "comfy/assetTags",
  models: "comfy/models",
  vram: "comfy/vram"
} as const

/**
 * Every key of `ReactivityKeys`: what a new connection to ComfyUI
 * invalidates, and a server of a pool that is healthy again.
 *
 * @since 0.0.5
 * @category constants
 */
export const allReactivityKeys: ReadonlyArray<(typeof ReactivityKeys)[keyof typeof ReactivityKeys]> =
  Record.values(ReactivityKeys)

/**
 * @since 0.0.0
 * @category groups
 */
export class ComfyRpcs extends RpcGroup.make(
  GetSystemStats,
  GetFeatures,
  GetObjectInfo,
  SearchNodes,
  SuggestNodes,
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
  ListTemplates,
  SearchTemplates,
  ListAssets,
  GetAsset,
  GetAssetContent,
  GetAssetContentStream,
  HasAssetHash,
  UploadAsset,
  CreateAssetFromHash,
  UpdateAsset,
  DeleteAsset,
  ListAssetTags,
  RefineAssetTags,
  AddAssetTags,
  RemoveAssetTags
) {}
