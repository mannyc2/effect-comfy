/**
 * ComfyUI's HTTP shapes, and how they become the contract's values. Pure:
 * `ComfyHandlers` does the requests, this module reads their bodies.
 */
import { Array, DateTime, Effect, Equivalence, Option, Order, Predicate, Record, Result, Schema, String } from "effect"
import {
  GalleryEntry,
  type GalleryName,
  HistoryEntry,
  type HistoryV2Entry,
  ImageRef,
  type JobDetail,
  type JobEntry,
  type JobError,
  type JobsPage,
  JobStatus,
  NodeOutput,
  type NodeSearchResult,
  type NodeSummary,
  PromptId,
  type Queue,
  type QueueEntry,
  Queued,
  type WorkflowEntry,
  WorkflowPath
} from "../ComfySchema.ts"
import { PromptValidationError } from "../ComfyError.ts"
import type { ObjectInfo } from "../workflow/NodeSpec.ts"
import { pathPart } from "./http.ts"
import { NullAsMissing } from "./nullAsMissing.ts"

/**
 * A saved or gallery workflow, in either format, read as a JSON object; the
 * formats are told apart afterwards.
 */
export const AnyWorkflow = Schema.Record(Schema.String, Schema.Unknown)

// -----------------------------------------------------------------------------
// Prompts and the queue
// -----------------------------------------------------------------------------

/**
 * `POST /prompt` queued the workflow. `node_errors` is `{}` unless ComfyUI
 * left out outputs that failed validation.
 */
export const PromptAccepted = Queued.pipe(Schema.encodeKeys({ promptId: "prompt_id", nodeErrors: "node_errors" }))

/** What `PromptAccepted` read, with `nodeErrors` only when ComfyUI left outputs out. */
export const toQueued = (accepted: Queued): Queued =>
  accepted.nodeErrors === undefined || Record.isEmptyReadonlyRecord(accepted.nodeErrors)
    ? { promptId: accepted.promptId, number: accepted.number }
    : accepted

/** `POST /prompt` refused the workflow (HTTP 400). */
export const PromptRejected = Schema.Struct({
  error: Schema.Struct({ type: Schema.String, message: Schema.String, details: NullAsMissing(Schema.String) }),
  node_errors: Schema.Record(Schema.String, Schema.Unknown)
})

const isJsonObject = Schema.is(AnyWorkflow)

const scrubTraceback = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return Array.map(value, (item) => scrubTraceback(item))
  }
  if (isJsonObject(value)) {
    return withoutTracebacks(value)
  }
  return value
}

/**
 * Drops every `traceback` entry from ComfyUI's `node_errors`, at any depth:
 * Python tracebacks carry server file paths that a host must not send its
 * callers, while error types, messages, details and input names stay.
 */
export const withoutTracebacks = (nodeErrors: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
  Record.filterMap(nodeErrors, (value, key) =>
    key === "traceback" ? Result.failVoid : Result.succeed(scrubTraceback(value))
  )

/** The error a rejection stands for. ComfyUI sends `details` as "" when it has nothing to add. */
export const toRejection = ({ error, node_errors }: typeof PromptRejected.Type): PromptValidationError =>
  new PromptValidationError({
    message: error.message,
    errorType: error.type,
    ...(error.details === undefined || error.details === "" ? {} : { details: error.details }),
    nodeErrors: node_errors
  })

/** A queue entry, or a history entry's `prompt`: `[number, prompt id, prompt, extra_data, outputs]`. */
export const QueueItem = Schema.TupleWithRest(Schema.Tuple([Schema.Finite, PromptId]), [Schema.Unknown])

/** `GET /queue`. */
export const RawQueue = Schema.Struct({
  queue_running: Schema.Array(QueueItem),
  queue_pending: Schema.Array(QueueItem)
})

const decodeExtraData = Schema.decodeUnknownOption(
  Schema.Struct({ client_id: Schema.optional(Schema.NullOr(Schema.String)) })
)

/** Whether the client with this id queued the item, from its `extra_data`. */
export const queuedBy = (item: typeof QueueItem.Type, clientId: string): boolean =>
  Option.exists(decodeExtraData(item[3]), (extra) => extra.client_id === clientId)

const toEntry = ([number, promptId]: typeof QueueItem.Type): QueueEntry => ({ promptId, number })

/** The order prompts run in: by number, then id. */
export const byQueueOrder: Order.Order<{ readonly number: number; readonly promptId: string }> = Order.Struct({
  number: Order.Number,
  promptId: Order.String
})

const toEntries = (items: ReadonlyArray<typeof QueueItem.Type>) =>
  Array.sort(
    Array.map(items, (item) => toEntry(item)),
    byQueueOrder
  )

/** ComfyUI keeps pending prompts in a heap; this sorts them into the order they will run. */
export const toQueue = (raw: typeof RawQueue.Type): Queue => ({
  running: toEntries(raw.queue_running),
  pending: toEntries(raw.queue_pending)
})

/** The queue entry and item for this prompt id, if it is running or pending. */
export const findItem = (
  raw: typeof RawQueue.Type,
  promptId: string
): Option.Option<{ readonly entry: QueueEntry; readonly item: typeof QueueItem.Type }> =>
  Option.map(
    Array.findFirst([...raw.queue_running, ...raw.queue_pending], (item) => item[1] === promptId),
    (item) => ({ entry: toEntry(item), item })
  )

const sameIds = Array.makeEquivalence(Equivalence.Struct({ promptId: Equivalence.String }))

/** Two queues hold the same prompts in the same places. */
export const sameQueue: Equivalence.Equivalence<Queue> = Equivalence.Struct({ running: sameIds, pending: sameIds })

// -----------------------------------------------------------------------------
// History
// -----------------------------------------------------------------------------

const RawHistoryItem = Schema.Struct({
  prompt: QueueItem,
  // A prompt that failed before any node ran has no outputs.
  outputs: Schema.Record(Schema.String, NodeOutput).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  status: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        status_str: Schema.String,
        messages: Schema.optional(Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown])))
      })
    )
  )
})

/** `GET /history`, by prompt id. */
export const RawHistory = Schema.Record(Schema.String, RawHistoryItem)

const RawExecutionError = Schema.Struct({
  node_id: NullAsMissing(Schema.String),
  node_type: NullAsMissing(Schema.String),
  exception_type: Schema.optional(Schema.String),
  exception_message: Schema.optional(Schema.String)
})

const decodeExecutionError = Schema.decodeUnknownOption(RawExecutionError)

const toHistoryEntry = (raw: typeof RawHistoryItem.Type): HistoryEntry => {
  const [number, promptId] = raw.prompt
  const { outputs } = raw
  if (raw.status?.status_str === "success") {
    return HistoryEntry.cases.Succeeded.make({ promptId, number, outputs })
  }
  const messages = raw.status?.messages ?? []
  const message = (type: string) =>
    Array.findFirst(messages, ([name, data]) => (name === type ? decodeExecutionError(data) : Option.none()))
  // ComfyUI records an interrupt as an error with an `execution_interrupted` message.
  return Option.match(message("execution_interrupted"), {
    onSome: (interrupted) =>
      HistoryEntry.cases.Interrupted.make({ promptId, number, outputs, nodeId: interrupted.node_id }),
    onNone: () => {
      const error = Option.getOrElse(message("execution_error"), (): typeof RawExecutionError.Type => ({}))
      return HistoryEntry.cases.Failed.make({
        promptId,
        number,
        outputs,
        nodeId: error.node_id,
        nodeType: error.node_type,
        exceptionType: error.exception_type,
        message: error.exception_message ?? "ComfyUI reported the prompt as failed"
      })
    }
  })
}

/** The finished prompts in a history answer, oldest first. */
export const toHistory = (history: typeof RawHistory.Type): ReadonlyArray<HistoryEntry> =>
  Array.sort(
    Array.map(Record.values(history), (entry) => toHistoryEntry(entry)),
    byQueueOrder
  )

/** One prompt from a history answer, if it has finished. */
export const historyEntry = (history: typeof RawHistory.Type, promptId: string): Option.Option<HistoryEntry> =>
  Option.map(Record.get(history, promptId), (entry) => toHistoryEntry(entry))

// -----------------------------------------------------------------------------
// Jobs & History v2
// -----------------------------------------------------------------------------

const RawJobError = Schema.Struct({
  node_id: Schema.String,
  node_type: Schema.String,
  exception_type: Schema.String,
  exception_message: Schema.String,
  traceback: NullAsMissing(Schema.Array(Schema.String))
})

const rawJobFields = {
  id: PromptId,
  status: JobStatus,
  create_time: Schema.Finite,
  execution_start_time: NullAsMissing(Schema.Finite),
  execution_end_time: NullAsMissing(Schema.Finite),
  workflow_id: NullAsMissing(Schema.String),
  outputs_count: NullAsMissing(Schema.Int),
  previewable_outputs_count: NullAsMissing(Schema.Int),
  preview_output: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  execution_error: NullAsMissing(RawJobError)
}

const RawJobEntry = Schema.Struct(rawJobFields)

const RawPagination = Schema.Struct({
  offset: Schema.Int,
  limit: Schema.Int,
  total: Schema.Int,
  has_more: Schema.Boolean,
  next_cursor: NullAsMissing(Schema.String)
})

/** `GET /api/jobs`. */
export const RawJobsListResponse = Schema.Struct({
  jobs: Schema.Array(RawJobEntry),
  pagination: RawPagination
})

/** `GET /api/jobs/{job_id}`. */
export const RawJobDetailResponse = Schema.Struct({
  ...rawJobFields,
  update_time: NullAsMissing(Schema.Finite),
  outputs: NullAsMissing(Schema.Record(Schema.String, NodeOutput)),
  execution_meta: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  execution_status: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  workflow: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  workflow_version_id: NullAsMissing(Schema.String),
  user_id: NullAsMissing(Schema.String),
  workspace_id: NullAsMissing(Schema.String)
})

const toJobError = (raw: typeof RawJobError.Type, keepTracebacks: boolean): JobError => ({
  nodeId: raw.node_id,
  nodeType: raw.node_type,
  exceptionType: raw.exception_type,
  message: raw.exception_message,
  ...(keepTracebacks && raw.traceback !== undefined ? { traceback: raw.traceback } : {})
})

const toJobEntry = (raw: typeof RawJobEntry.Type, keepTracebacks: boolean): JobEntry => ({
  id: raw.id,
  status: raw.status,
  createTime: raw.create_time,
  ...(raw.execution_start_time === undefined ? {} : { executionStartTime: raw.execution_start_time }),
  ...(raw.execution_end_time === undefined ? {} : { executionEndTime: raw.execution_end_time }),
  ...(raw.workflow_id === undefined ? {} : { workflowId: raw.workflow_id }),
  ...(raw.outputs_count === undefined ? {} : { outputsCount: raw.outputs_count }),
  ...(raw.previewable_outputs_count === undefined ? {} : { previewableOutputsCount: raw.previewable_outputs_count }),
  ...(raw.preview_output === undefined ? {} : { previewOutput: raw.preview_output }),
  ...(raw.execution_error === undefined ? {} : { executionError: toJobError(raw.execution_error, keepTracebacks) })
})

/** Decodes a `GET /api/jobs` response, stripping tracebacks when `keepTracebacks` is false. */
export const toJobsPage = (raw: typeof RawJobsListResponse.Type, keepTracebacks: boolean): JobsPage => ({
  jobs: Array.map(raw.jobs, (entry) => toJobEntry(entry, keepTracebacks)),
  pagination: {
    offset: raw.pagination.offset,
    limit: raw.pagination.limit,
    total: raw.pagination.total,
    hasMore: raw.pagination.has_more,
    ...(raw.pagination.next_cursor === undefined || raw.pagination.next_cursor === ""
      ? {}
      : { nextCursor: raw.pagination.next_cursor })
  }
})

/** Decodes a `GET /api/jobs/{job_id}` response, stripping tracebacks when `keepTracebacks` is false. */
export const toJobDetail = (raw: typeof RawJobDetailResponse.Type, keepTracebacks: boolean): JobDetail => ({
  ...toJobEntry(raw, keepTracebacks),
  ...(raw.update_time === undefined ? {} : { updateTime: raw.update_time }),
  ...(raw.outputs === undefined ? {} : { outputs: raw.outputs }),
  ...(raw.execution_meta === undefined ? {} : { executionMeta: raw.execution_meta }),
  ...(raw.execution_status === undefined
    ? {}
    : { executionStatus: keepTracebacks ? raw.execution_status : withoutTracebacks(raw.execution_status) }),
  ...(raw.workflow === undefined ? {} : { workflow: raw.workflow }),
  ...(raw.workflow_version_id === undefined ? {} : { workflowVersionId: raw.workflow_version_id }),
  ...(raw.user_id === undefined ? {} : { userId: raw.user_id }),
  ...(raw.workspace_id === undefined ? {} : { workspaceId: raw.workspace_id })
})

const RawHistoryV2Prompt = Schema.Struct({
  prompt_id: NullAsMissing(PromptId),
  priority: NullAsMissing(Schema.Finite),
  extra_data: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  prompt: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  outputs_to_execute: NullAsMissing(Schema.Array(Schema.String))
})

const RawHistoryV2Item = Schema.Struct({
  prompt_id: NullAsMissing(PromptId),
  create_time: NullAsMissing(Schema.Finite),
  workflow_id: NullAsMissing(Schema.String),
  outputs: Schema.Record(Schema.String, NodeOutput).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  status: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  meta: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  prompt: NullAsMissing(RawHistoryV2Prompt)
})

/** `GET /api/history_v2`. */
export const RawHistoryV2ListResponse = Schema.Struct({
  history: Schema.Array(RawHistoryV2Item)
})

/** `GET /api/history_v2/{prompt_id}`. */
export const RawHistoryV2DetailResponse = Schema.Record(Schema.String, RawHistoryV2Item)

const toHistoryV2Entry = (
  raw: typeof RawHistoryV2Item.Type,
  fallbackId: PromptId | undefined,
  keepTracebacks: boolean
): Option.Option<HistoryV2Entry> => {
  const promptId = raw.prompt_id ?? raw.prompt?.prompt_id ?? fallbackId
  if (promptId === undefined) {
    return Option.none()
  }
  const priority = raw.prompt?.priority
  const extraData = raw.prompt?.extra_data
  const prompt = raw.prompt?.prompt
  const outputsToExecute = raw.prompt?.outputs_to_execute
  return Option.some({
    promptId,
    ...(priority === undefined ? {} : { priority }),
    ...(raw.create_time === undefined ? {} : { createTime: raw.create_time }),
    ...(raw.workflow_id === undefined ? {} : { workflowId: raw.workflow_id }),
    outputs: raw.outputs,
    ...(raw.status === undefined ? {} : { status: keepTracebacks ? raw.status : withoutTracebacks(raw.status) }),
    ...(raw.meta === undefined ? {} : { meta: raw.meta }),
    ...(extraData === undefined ? {} : { extraData }),
    ...(prompt === undefined ? {} : { prompt }),
    ...(outputsToExecute === undefined ? {} : { outputsToExecute })
  })
}

/** Decodes `GET /api/history_v2`. */
export const toHistoryV2List = (
  raw: typeof RawHistoryV2ListResponse.Type,
  keepTracebacks: boolean
): ReadonlyArray<HistoryV2Entry> =>
  Array.getSomes(Array.map(raw.history, (item) => toHistoryV2Entry(item, undefined, keepTracebacks)))

/** Decodes `GET /api/history_v2/{prompt_id}`. */
export const toHistoryV2Detail = (
  raw: typeof RawHistoryV2DetailResponse.Type,
  promptId: PromptId,
  keepTracebacks: boolean
): ReadonlyArray<HistoryV2Entry> =>
  Option.match(
    Option.flatMap(Record.get(raw, promptId), (item) => toHistoryV2Entry(item, promptId, keepTracebacks)),
    {
      onNone: () => [],
      onSome: (entry) => [entry]
    }
  )

// -----------------------------------------------------------------------------
// Node search
// -----------------------------------------------------------------------------

const defaultSearchLimit = 50

const inputNamesOf = (definition: ObjectInfo[string]): ReadonlyArray<string> => {
  const required = definition.input_order?.required ?? Record.keys(definition.input.required ?? {})
  const optional = definition.input_order?.optional ?? Record.keys(definition.input.optional ?? {})
  return Array.dedupe([...required, ...optional])
}

const outputNamesOf = (definition: ObjectInfo[string]): ReadonlyArray<string> => {
  if (definition.output_name !== undefined && definition.output_name !== null) {
    return definition.output_name
  }
  return Array.map(definition.output, (item) => (Predicate.isString(item) ? item : "*"))
}

const byNodeName: Order.Order<NodeSummary> = Order.mapInput(String.Order, (node) => node.name)

/** Summarizes and filters `/object_info` entries for `SearchNodes`. */
export const searchNodes = (
  info: ObjectInfo,
  options: {
    readonly query?: string | undefined
    readonly category?: string | undefined
    readonly outputOnly?: boolean | undefined
    readonly limit?: number | undefined
  }
): NodeSearchResult => {
  const query = options.query === undefined ? "" : String.toLowerCase(String.trim(options.query))
  const category = options.category === undefined ? "" : String.toLowerCase(String.trim(options.category))
  const outputOnly = options.outputOnly === true
  const limit = options.limit ?? defaultSearchLimit

  const matched = Array.filterMap(Record.toEntries(info), ([name, def]) => {
    const outputNode = def.output_node === true
    if (outputOnly && !outputNode) {
      return Result.failVoid
    }
    const cat = def.category ?? ""
    if (category !== "" && !String.startsWith(category)(String.toLowerCase(cat))) {
      return Result.failVoid
    }
    const displayName = def.display_name ?? name
    const description = def.description ?? undefined
    if (query !== "") {
      const haystack = String.toLowerCase(`${name}\0${displayName}\0${cat}\0${description ?? ""}`)
      if (!String.includes(query)(haystack)) {
        return Result.failVoid
      }
    }
    const summary: NodeSummary = {
      name,
      displayName,
      category: cat,
      ...(description === undefined || description === "" ? {} : { description }),
      ...(def.python_module === undefined || def.python_module === null ? {} : { module: def.python_module }),
      outputNode,
      inputs: inputNamesOf(def),
      outputs: outputNamesOf(def)
    }
    return Result.succeed(summary)
  })

  const sorted = Array.sort(matched, byNodeName)
  return {
    total: sorted.length,
    nodes: Array.take(sorted, limit)
  }
}

// -----------------------------------------------------------------------------
// Files
// -----------------------------------------------------------------------------

/** `POST /upload/image`: where the file was stored, under the name ComfyUI chose. */
export const Uploaded = ImageRef.pipe(Schema.encodeKeys({ filename: "name" }))

/** The value an input takes for an uploaded file: its path in the input folder. */
export const uploadedName = (ref: ImageRef): string =>
  ref.subfolder === "" ? ref.filename : `${ref.subfolder}/${ref.filename}`

// -----------------------------------------------------------------------------
// Saved workflows
// -----------------------------------------------------------------------------

/** Where the editor saves workflows in a user's folder. */
const WORKFLOWS = "workflows/"

/**
 * One user-data path as the segment ComfyUI reads back as that path. The
 * routes take the path as one segment, so `/` is sent as `%2F`; and ComfyUI
 * decodes a path that still holds a `%` a second time (`user_manager.py`), so
 * a `%` is encoded twice, or `a%41.json` would be stored as `aA.json`.
 */
const userDataSegment = (path: WorkflowPath): string => pathPart(String.replaceAll("%", "%25")(`${WORKFLOWS}${path}`))

/** The address of a saved workflow. */
export const workflowUrl = (path: WorkflowPath): string => `/userdata/${userDataSegment(path)}`

/** The address that moves a saved workflow. */
export const moveUrl = (from: WorkflowPath, to: WorkflowPath): string =>
  `${workflowUrl(from)}/move/${userDataSegment(to)}`

/** The query of a write: ComfyUI's own default is to overwrite; ours is not to. */
export const writeParams = (overwrite: boolean | undefined) => ({
  overwrite: overwrite === true ? "true" : "false",
  full_info: "true"
})

/** An entry of `GET /v2/userdata`: `path` is relative to the user's folder, `modified` in seconds. */
export const RawUserFile = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  type: Schema.Literals(["file", "directory"]),
  size: Schema.optional(Schema.Finite),
  modified: Schema.optional(Schema.Finite)
})

const decodeWorkflowPath = Schema.decodeUnknownResult(WorkflowPath)

/**
 * A listed file as a saved workflow, when a `WorkflowPath` can name it, so
 * every path listed can be read, moved and deleted: no folders, the editor's
 * hidden files, or other files.
 */
export const toWorkflowEntry = (file: typeof RawUserFile.Type): Result.Result<WorkflowEntry, unknown> =>
  file.type === "file" && String.startsWith(WORKFLOWS)(file.path)
    ? Result.map(decodeWorkflowPath(String.slice(WORKFLOWS.length)(file.path)), (path) => ({
        path,
        size: file.size,
        modified: file.modified === undefined ? undefined : DateTime.fromEpochSeconds(file.modified)
      }))
    : Result.failVoid

/** What a write answers with `full_info=true`, `modified` in milliseconds. */
export const RawFileInfo = Schema.Struct({ size: Schema.Finite, modified: Schema.Finite })

/** The saved workflow a write answered for. */
export const savedEntry = (info: typeof RawFileInfo.Type, path: WorkflowPath): WorkflowEntry => ({
  path,
  size: info.size,
  modified: DateTime.fromEpochSeconds(info.modified / 1000)
})

// -----------------------------------------------------------------------------
// The template gallery
// -----------------------------------------------------------------------------

/** `GET /templates/index.json`: ComfyUI's templates, in groups. */
export const RawGalleryIndex = Schema.Array(
  Schema.Struct({
    title: Schema.optional(Schema.String),
    templates: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        title: Schema.optional(Schema.String),
        description: Schema.optional(Schema.String),
        mediaType: Schema.optional(Schema.String)
      })
    )
  })
)

/** `GET /api/workflow_templates`: custom node folder to workflow names. */
export const RawCustomTemplates = Schema.Record(Schema.String, Schema.Array(Schema.String))

const decodeGalleryEntry = Schema.decodeUnknownResult(GalleryEntry)

/** The gallery's workflows; a name a `GalleryName` cannot hold is left out, since it could not be loaded. */
export const toGalleryEntries = (
  index: typeof RawGalleryIndex.Type,
  custom: typeof RawCustomTemplates.Type
): ReadonlyArray<GalleryEntry> =>
  Array.filterMap(
    [
      ...Array.flatMap(index, (group) =>
        Array.map(group.templates, (template) => ({ _tag: "Builtin", ...template, group: group.title }))
      ),
      ...Array.flatMap(Record.toEntries(custom), ([module, names]) =>
        Array.map(names, (name) => ({ _tag: "Custom", name, module }))
      )
    ],
    (entry) => decodeGalleryEntry(entry)
  )

/** The address of a workflow in the gallery. */
export const galleryUrl = (name: GalleryName, module: GalleryName | undefined): string =>
  module === undefined
    ? `/templates/${pathPart(name)}.json`
    : `/api/workflow_templates/${pathPart(module)}/${pathPart(name)}.json`
