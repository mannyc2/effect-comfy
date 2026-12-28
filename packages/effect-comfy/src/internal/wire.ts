/**
 * ComfyUI's HTTP shapes, and how they become the contract's values. Pure:
 * `ComfyHandlers` does the requests, this module reads their bodies.
 */
import {
  Array,
  DateTime,
  Effect,
  Equivalence,
  HashSet,
  Option,
  Order,
  Predicate,
  Record,
  Result,
  Schema,
  SchemaGetter,
  String
} from "effect"
import {
  type Asset,
  AssetHash,
  AssetId,
  type AssetsPage,
  type AssetTagsAdded,
  type AssetTagsPage,
  type AssetTagsRemoved,
  type CreatedAsset,
  type ExtraInfo,
  FolderType,
  GalleryEntry,
  type GalleryName,
  HistoryEntry,
  ImageRef,
  InputMapping,
  type JobDetail,
  type JobEntry,
  type JobError,
  type JobsPage,
  JobStatus,
  type NodeError,
  type NodeErrors,
  NodeOutput,
  type NodeReplacement,
  type NodeReplacements,
  type NodeSearchResult,
  type NodeSummary,
  PromptId,
  type Queue,
  type QueueEntry,
  type Queued,
  TagCount,
  type ValidationIssue,
  type WorkflowEntry,
  WorkflowPath
} from "../ComfySchema.ts"
import { PromptValidationError } from "../ComfyError.ts"
import type { ObjectInfo } from "../workflow/NodeSpec.ts"
import { pathPart } from "./http.ts"
import { ExceptionMessage, failureText } from "./exceptionMessage.ts"
import { NullAsMissing } from "./nullAsMissing.ts"
import { typedField } from "./typedField.ts"

// -----------------------------------------------------------------------------
// Prompts and the queue
// -----------------------------------------------------------------------------

/**
 * `POST /api/prompt` queued the workflow. `node_errors` is `{}` unless ComfyUI
 * left out outputs that failed validation.
 */
export const PromptAccepted = Schema.Struct({
  prompt_id: PromptId,
  number: Schema.Finite,
  node_errors: Schema.optional(Schema.Unknown)
})

/** `POST /api/prompt` refused the workflow (HTTP 400). */
export const PromptRejected = Schema.Struct({
  error: Schema.Struct({
    type: Schema.String,
    message: Schema.String,
    details: NullAsMissing(Schema.String),
    extra_info: Schema.optional(Schema.Unknown)
  }),
  node_errors: Schema.optional(Schema.Unknown)
})

const JsonObject = Schema.Record(Schema.String, Schema.Unknown)

const isJsonObject = Schema.is(JsonObject)

/** `withoutTracebacks` for a value that may be no record, such as what a custom node sends. */
export const scrubTraceback = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return Array.map(value, (item) => scrubTraceback(item))
  }
  if (isJsonObject(value)) {
    return withoutTracebacks(value)
  }
  return value
}

/**
 * Drops every `traceback` entry from a ComfyUI answer, at any depth: Python
 * tracebacks carry server file paths that a host must not send its callers,
 * while error types, messages, details and input names stay.
 */
export const withoutTracebacks = (record: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
  Record.filterMap(record, (value, key) =>
    key === "traceback" ? Result.failVoid : Result.succeed(scrubTraceback(value))
  )

// ComfyUI writes a validation report itself, but a custom node or another
// server may answer with anything, so each part is read on its own: one that
// cannot be read gives "" or nothing, and the rest of the report stays.
const decodeObject = Schema.decodeUnknownOption(JsonObject)
const decodeList = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))
const decodeText = Schema.decodeUnknownOption(Schema.String)
const decodeTexts = Schema.decodeUnknownOption(Schema.Array(Schema.String))

const objectOf = (value: unknown): Readonly<Record<string, unknown>> =>
  Option.getOrElse(decodeObject(value), () => ({}))

const objectAt = (record: Readonly<Record<string, unknown>>, key: string): Readonly<Record<string, unknown>> =>
  Option.getOrElse(
    Option.flatMap(Record.get(record, key), (value) => decodeObject(value)),
    () => ({})
  )

const listAt = (record: Readonly<Record<string, unknown>>, key: string): ReadonlyArray<unknown> =>
  Option.getOrElse(
    Option.flatMap(Record.get(record, key), (value) => decodeList(value)),
    () => []
  )

const textAt = (record: Readonly<Record<string, unknown>>, key: string): Option.Option<string> =>
  Option.flatMap(Record.get(record, key), (value) => decodeText(value))

// The `extra_info` keys `ExtraInfo` reads under camelCase names, with those
// names: a key a custom node sends under one of them is dropped, so it cannot
// stand for a value of another type.
const extraInfoKeys: ReadonlyArray<string> = [
  "input_name",
  "inputName",
  "input_config",
  "inputConfig",
  "received_value",
  "receivedValue",
  "exception_type",
  "exceptionType",
  "exception_message",
  "exceptionMessage",
  "traceback",
  "node_id",
  "nodeId",
  "class_type",
  "classType",
  "node_title",
  "nodeTitle"
]

const toExtraInfo = (raw: Readonly<Record<string, unknown>>): ExtraInfo => {
  const text = (key: string) => Option.getOrUndefined(textAt(raw, key))
  const inputName = text("input_name")
  const exceptionType = text("exception_type")
  const exceptionMessage = text("exception_message")
  const nodeId = text("node_id")
  const classType = text("class_type")
  const nodeTitle = text("node_title")
  const traceback = Option.getOrUndefined(Option.flatMap(Record.get(raw, "traceback"), (value) => decodeTexts(value)))
  const inputConfig = Record.get(raw, "input_config")
  const receivedValue = Record.get(raw, "received_value")
  return {
    ...Record.filter(raw, (_, key) => !Array.contains(extraInfoKeys, key)),
    ...(inputName === undefined ? {} : { inputName }),
    ...(Option.isSome(inputConfig) ? { inputConfig: inputConfig.value } : {}),
    ...(Option.isSome(receivedValue) ? { receivedValue: receivedValue.value } : {}),
    ...(exceptionType === undefined ? {} : { exceptionType }),
    ...(exceptionMessage === undefined ? {} : { exceptionMessage }),
    ...(traceback === undefined ? {} : { traceback }),
    ...(nodeId === undefined ? {} : { nodeId }),
    ...(classType === undefined ? {} : { classType }),
    ...(nodeTitle === undefined ? {} : { nodeTitle })
  }
}

const toIssue = (raw: Readonly<Record<string, unknown>>): ValidationIssue => ({
  type: Option.getOrElse(textAt(raw, "type"), () => ""),
  message: Option.getOrElse(textAt(raw, "message"), () => ""),
  details: Option.getOrElse(textAt(raw, "details"), () => ""),
  extraInfo: toExtraInfo(objectAt(raw, "extra_info"))
})

const toNodeError = (raw: Readonly<Record<string, unknown>>): NodeError => ({
  classType: Option.getOrElse(textAt(raw, "class_type"), () => ""),
  dependentOutputs: Array.getSomes(Array.map(listAt(raw, "dependent_outputs"), (id) => decodeText(id))),
  errors: Array.getSomes(
    Array.map(listAt(raw, "errors"), (issue) => Option.map(decodeObject(issue), (read) => toIssue(read)))
  )
})

// An answer as a host passes it on: without tracebacks, unless they are kept.
const scrubbed = (value: unknown, keepTracebacks: boolean): unknown => (keepTracebacks ? value : scrubTraceback(value))

/**
 * ComfyUI's `node_errors`, without tracebacks unless `keepTracebacks`. A
 * node's entry that is not an object still names a node that failed, so it
 * stays, with nothing read from it.
 */
export const toNodeErrors = (raw: unknown, keepTracebacks: boolean): NodeErrors =>
  Record.map(objectOf(scrubbed(raw, keepTracebacks)), (node) => toNodeError(objectOf(node)))

/** What `PromptAccepted` read, with `nodeErrors` only when ComfyUI left outputs out. */
export const toQueued = (accepted: typeof PromptAccepted.Type, keepTracebacks: boolean): Queued => {
  const nodeErrors = toNodeErrors(accepted.node_errors, keepTracebacks)
  return Record.isEmptyReadonlyRecord(nodeErrors)
    ? { promptId: accepted.prompt_id, queueNumber: accepted.number }
    : { promptId: accepted.prompt_id, queueNumber: accepted.number, nodeErrors }
}

/**
 * The error a rejection stands for. ComfyUI sends `details` as "", and
 * `extra_info` as `{}`, when it has nothing to add.
 */
export const toRejection = (
  { error, node_errors }: typeof PromptRejected.Type,
  keepTracebacks: boolean
): PromptValidationError => {
  const extraInfo = toExtraInfo(objectOf(scrubbed(error.extra_info, keepTracebacks)))
  return new PromptValidationError({
    message: error.message,
    errorType: error.type,
    ...(error.details === undefined || error.details === "" ? {} : { details: error.details }),
    ...(Record.isEmptyReadonlyRecord(extraInfo) ? {} : { extraInfo }),
    nodeErrors: toNodeErrors(node_errors, keepTracebacks)
  })
}

// A prompt that is to run last can have the number `float("inf")`, from a script in Python. JSON has no
// word for it, so it comes as `null`, and `float("-inf")`, to run first, as the lowest number (`pythonJson.ts`).
const QueueNumber = Schema.NullOr(Schema.Finite).pipe(
  Schema.decodeTo(Schema.Finite, {
    decode: SchemaGetter.transform((number) => number ?? Number.MAX_VALUE),
    encode: SchemaGetter.passthrough()
  })
)

/** A queue entry, or a history entry's `prompt`: `[number, prompt id, prompt, extra_data, outputs]`. */
export const QueueItem = Schema.TupleWithRest(Schema.Tuple([QueueNumber, PromptId]), [Schema.Unknown])

/** `GET /api/queue`. */
export const RawQueue = Schema.Struct({
  queue_running: Schema.Array(QueueItem),
  queue_pending: Schema.Array(QueueItem)
})

const decodeExtraData = Schema.decodeUnknownOption(
  Schema.Struct({ client_id: Schema.optional(Schema.NullOr(Schema.String)) })
)

/** The prompts in the queue that the client with this id queued, from their `extra_data`. */
export const queuedBy = (raw: typeof RawQueue.Type, clientId: string): HashSet.HashSet<PromptId> =>
  HashSet.fromIterable(
    Array.filterMap([...raw.queue_running, ...raw.queue_pending], (item) =>
      Option.exists(decodeExtraData(item[3]), (extra) => extra.client_id === clientId)
        ? Result.succeed(item[1])
        : Result.failVoid
    )
  )

const toEntry = ([queueNumber, promptId]: typeof QueueItem.Type): QueueEntry => ({ promptId, queueNumber })

/** The order prompts run in: by number, then id. */
export const byQueueOrder: Order.Order<{ readonly queueNumber: number; readonly promptId: string }> = Order.Struct({
  queueNumber: Order.Number,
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

/** `GET /api/history`, by prompt id. */
export const RawHistory = Schema.Record(Schema.String, RawHistoryItem)

const RawExecutionError = Schema.Struct({
  node_id: NullAsMissing(Schema.String),
  node_type: NullAsMissing(Schema.String),
  exception_type: Schema.optional(Schema.String),
  exception_message: Schema.optional(ExceptionMessage)
})

const decodeExecutionError = Schema.decodeUnknownOption(RawExecutionError)

const toHistoryEntry = (raw: typeof RawHistoryItem.Type): HistoryEntry => {
  const [queueNumber, promptId] = raw.prompt
  const { outputs } = raw
  if (raw.status?.status_str === "success") {
    return HistoryEntry.cases.Succeeded.make({ promptId, queueNumber, outputs })
  }
  const messages = raw.status?.messages ?? []
  const message = (type: string) =>
    Array.findFirst(messages, ([name, data]) => (name === type ? decodeExecutionError(data) : Option.none()))
  // ComfyUI records an interrupt as an error with an `execution_interrupted` message.
  return Option.match(message("execution_interrupted"), {
    onSome: (interrupted) =>
      HistoryEntry.cases.Interrupted.make({ promptId, queueNumber, outputs, nodeId: interrupted.node_id }),
    onNone: () => {
      const error = Option.getOrElse(message("execution_error"), (): typeof RawExecutionError.Type => ({}))
      return HistoryEntry.cases.Failed.make({
        promptId,
        queueNumber,
        outputs,
        nodeId: error.node_id,
        classType: error.node_type,
        exceptionType: error.exception_type,
        message: failureText(error.exception_message ?? "ComfyUI reported the prompt as failed", error.exception_type)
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
// Jobs
// -----------------------------------------------------------------------------

// The `execution_error` message ComfyUI keeps in a failed prompt's history.
const RawJobError = Schema.Struct({
  node_id: Schema.String,
  node_type: Schema.String,
  exception_type: Schema.String,
  exception_message: ExceptionMessage,
  traceback: NullAsMissing(Schema.Array(Schema.String))
})

const RawJobPreviewOutput = Schema.StructWithRest(
  Schema.Struct({
    id: typedField(AssetId),
    filename: typedField(Schema.String),
    subfolder: typedField(Schema.String),
    type: typedField(FolderType),
    backend: typedField(Schema.String),
    nodeId: typedField(Schema.String),
    mediaType: typedField(Schema.String),
    content: typedField(Schema.String),
    truncated: typedField(Schema.Boolean)
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)

// ComfyUI drops every key whose value is `None` (`prune_dict`).
const rawJobFields = {
  id: PromptId,
  status: JobStatus,
  priority: NullAsMissing(Schema.Finite),
  create_time: NullAsMissing(Schema.Finite),
  execution_start_time: NullAsMissing(Schema.Finite),
  execution_end_time: NullAsMissing(Schema.Finite),
  // Whatever the workflow has as its `id`.
  workflow_id: typedField(Schema.String),
  outputs_count: NullAsMissing(Schema.Int),
  previewable_outputs_count: NullAsMissing(Schema.Int),
  preview_output: NullAsMissing(RawJobPreviewOutput),
  execution_error: NullAsMissing(RawJobError)
}

const RawJobEntry = Schema.Struct(rawJobFields)

// `limit` is `null` when the request set none.
const RawPagination = Schema.Struct({
  offset: Schema.Int,
  limit: NullAsMissing(Schema.Int),
  total: Schema.Int,
  has_more: Schema.Boolean
})

/** `GET /api/jobs`. */
export const RawJobsListResponse = Schema.Struct({
  jobs: Schema.Array(RawJobEntry),
  pagination: RawPagination
})

/** `GET /api/jobs/{job_id}`. */
export const RawJobDetailResponse = Schema.Struct({
  ...rawJobFields,
  outputs: NullAsMissing(Schema.Record(Schema.String, NodeOutput)),
  execution_meta: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  execution_status: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown)),
  workflow: NullAsMissing(Schema.Record(Schema.String, Schema.Unknown))
})

const toJobError = (raw: typeof RawJobError.Type, keepTracebacks: boolean): JobError => ({
  nodeId: raw.node_id,
  classType: raw.node_type,
  exceptionType: raw.exception_type,
  message: failureText(raw.exception_message, raw.exception_type),
  ...(keepTracebacks && raw.traceback !== undefined ? { traceback: raw.traceback } : {})
})

// A time in milliseconds since 1970, without any fraction of one, which the
// binary format cannot hold. One too far off for a date is left out, rather than
// failing everything listed with it.
const dateOf = (millis: number | undefined): DateTime.Utc | undefined =>
  millis === undefined ? undefined : Option.getOrUndefined(DateTime.make(millis))

const toJobTimes = (
  raw: typeof RawJobEntry.Type
): Pick<JobEntry, "createTime" | "executionStartTime" | "executionEndTime"> => {
  const createTime = dateOf(raw.create_time)
  const executionStartTime = dateOf(raw.execution_start_time)
  const executionEndTime = dateOf(raw.execution_end_time)
  return {
    ...(createTime === undefined ? {} : { createTime }),
    ...(executionStartTime === undefined ? {} : { executionStartTime }),
    ...(executionEndTime === undefined ? {} : { executionEndTime })
  }
}

const toJobEntry = (raw: typeof RawJobEntry.Type, keepTracebacks: boolean): JobEntry => ({
  id: raw.id,
  status: raw.status,
  ...(raw.priority === undefined ? {} : { queueNumber: raw.priority }),
  ...toJobTimes(raw),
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
    ...(raw.pagination.limit === undefined ? {} : { limit: raw.pagination.limit }),
    total: raw.pagination.total,
    hasMore: raw.pagination.has_more
  }
})

/**
 * Decodes a `GET /api/jobs/{job_id}` response, stripping tracebacks when
 * `keepTracebacks` is false: from the error, and from the history's status
 * messages.
 */
export const toJobDetail = (raw: typeof RawJobDetailResponse.Type, keepTracebacks: boolean): JobDetail => ({
  ...toJobEntry(raw, keepTracebacks),
  ...(raw.outputs === undefined ? {} : { outputs: raw.outputs }),
  ...(raw.execution_meta === undefined ? {} : { executionMeta: raw.execution_meta }),
  ...(raw.execution_status === undefined
    ? {}
    : { executionStatus: keepTracebacks ? raw.execution_status : withoutTracebacks(raw.execution_status) }),
  ...(raw.workflow === undefined ? {} : { workflow: raw.workflow })
})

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
    if (category !== "" && !String.startsWith(String.toLowerCase(cat), category)) {
      return Result.failVoid
    }
    const displayName = def.display_name ?? name
    const description = def.description ?? undefined
    if (query !== "") {
      const haystack = String.toLowerCase(`${name}\0${displayName}\0${cat}\0${description ?? ""}`)
      if (!String.includes(haystack, query)) {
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

/** `POST /api/upload/image`: where the file was stored, under the name ComfyUI chose. */
export const Uploaded = ImageRef.pipe(Schema.encodeKeys({ filename: "name" }))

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
const userDataSegment = (path: WorkflowPath): string => pathPart(String.replaceAll(`${WORKFLOWS}${path}`, "%", "%25"))

/** The address of a saved workflow. */
export const workflowUrl = (path: WorkflowPath): string => `/api/userdata/${userDataSegment(path)}`

/** The address that moves a saved workflow. */
export const moveUrl = (from: WorkflowPath, to: WorkflowPath): string =>
  `${workflowUrl(from)}/move/${userDataSegment(to)}`

/** The query of a write: ComfyUI's own default is to overwrite; ours is not to. */
export const writeParams = (overwrite: boolean | undefined) => ({
  overwrite: overwrite === true ? "true" : "false",
  full_info: "true"
})

/** An entry of `GET /api/v2/userdata`: `path` is relative to the user's folder, `modified` in seconds with a fraction. */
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
  file.type === "file" && String.startsWith(file.path, WORKFLOWS)
    ? Result.map(decodeWorkflowPath(String.slice(file.path, WORKFLOWS.length)), (path) => ({
        path,
        size: file.size,
        modified: file.modified === undefined ? undefined : dateOf(file.modified * 1000)
      }))
    : Result.failVoid

/** What a write answers with `full_info=true`, `modified` in milliseconds. */
export const RawFileInfo = Schema.Struct({ size: Schema.Finite, modified: Schema.Finite })

/** The saved workflow a write answered for. */
export const savedEntry = (info: typeof RawFileInfo.Type, path: WorkflowPath): WorkflowEntry => ({
  path,
  size: info.size,
  modified: dateOf(info.modified)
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
        mediaType: Schema.optional(Schema.String),
        tags: typedField(Schema.Array(Schema.String)),
        models: typedField(Schema.Array(Schema.String)),
        size: typedField(Schema.Finite),
        usage: typedField(Schema.Finite),
        openSource: typedField(Schema.Boolean),
        OpenSource: typedField(Schema.Boolean)
      })
    )
  })
)

type RawTemplate = (typeof RawGalleryIndex.Type)[number]["templates"][number]

// ComfyUI says it with `openSource`, which it first wrote `OpenSource`. Of a
// template without either, as all were until ComfyUI 0.3.59, the name says it.
const usesApiNodes = ({ name, OpenSource, openSource = OpenSource }: RawTemplate): boolean =>
  openSource === undefined ? String.startsWith(name, "api_") : !openSource

// ComfyUI 0.3.55 to 0.3.66 gave GB, of 1024³ bytes. No model file is under 1 KB.
const inBytes = (size: number): number => (size < 1024 ? Math.round(size * 1024 ** 3) : size)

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
        Array.map(group.templates, (template) => ({
          _tag: "Builtin",
          ...template,
          group: group.title,
          ...(template.size === undefined ? {} : { size: inBytes(template.size) }),
          ...(usesApiNodes(template) ? { apiNodes: true } : {})
        }))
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

// -----------------------------------------------------------------------------
// Node replacements
// -----------------------------------------------------------------------------

/** What `GET /api/node_replacements` sends: lists of ComfyUI's `NodeReplace.as_dict()`, by the class each replaces. */
export const RawNodeReplacements = Schema.Record(Schema.String, Schema.Unknown)

// Custom nodes register replacements too, writing their mappings by hand,
// so each replacement and each mapping is read on its own, and one that
// cannot be read is left out.
const decodeReplacement = Schema.decodeUnknownOption(
  Schema.Struct({
    new_node_id: Schema.String,
    old_widget_ids: Schema.optional(Schema.Unknown),
    input_mapping: Schema.optional(Schema.Unknown),
    output_mapping: Schema.optional(Schema.Unknown)
  })
)
const decodeInputMap = Schema.decodeUnknownOption(
  Schema.Struct({
    new_id: Schema.String,
    old_id: Schema.optional(Schema.Unknown),
    set_value: Schema.optional(Schema.Unknown)
  })
)
const decodeOutputMap = Schema.decodeUnknownOption(Schema.Struct({ old_idx: Schema.Int, new_idx: Schema.Int }))

const listOf = (value: unknown): ReadonlyArray<unknown> => Option.getOrElse(decodeList(value), () => [])

// As ComfyUI applies a mapping: a `set_value` key, whatever its value (`null`
// too), sets the input; otherwise `old_id` names the old input to take. One
// with neither changes nothing, so it is left out.
const toInputMapping = (raw: unknown): Option.Option<InputMapping> =>
  Option.flatMap(decodeInputMap(raw), (map) => {
    if (map.set_value !== undefined) {
      return Option.some(InputMapping.cases.SetValue.make({ input: map.new_id, value: map.set_value }))
    }
    return Predicate.isString(map.old_id)
      ? Option.some(InputMapping.cases.FromOld.make({ input: map.new_id, oldInput: map.old_id }))
      : Option.none()
  })

const toNodeReplacement = (raw: unknown): Option.Option<NodeReplacement> =>
  Option.map(decodeReplacement(raw), (replacement) => ({
    newClass: replacement.new_node_id,
    // The names stand for positions, so a list with one that is not a name
    // names none.
    oldWidgets: Option.getOrElse(decodeTexts(replacement.old_widget_ids), () => []),
    inputs: Array.getSomes(Array.map(listOf(replacement.input_mapping), (map) => toInputMapping(map))),
    outputs: Array.getSomes(
      Array.map(listOf(replacement.output_mapping), (map) =>
        Option.map(decodeOutputMap(map), (output) => ({ oldIndex: output.old_idx, newIndex: output.new_idx }))
      )
    )
  }))

/** The replacements ComfyUI lists, each class with at least one. */
export const toNodeReplacements = (raw: typeof RawNodeReplacements.Type): NodeReplacements =>
  Record.filter(
    Record.map(raw, (list) => Array.getSomes(Array.map(listOf(list), (item) => toNodeReplacement(item)))),
    (replacements) => replacements.length > 0
  )

// -----------------------------------------------------------------------------
// Assets
// -----------------------------------------------------------------------------

const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/u

// ComfyUI writes its times in UTC but does not say so (`2026-12-23T10:00:00`),
// and a `Date` reads a time without a zone as local.
const ComfyTime = Schema.String.pipe(
  Schema.decode({
    decode: SchemaGetter.transform((time) => (zoned.test(time) ? time : `${time}Z`)),
    encode: SchemaGetter.passthrough()
  }),
  Schema.decodeTo(Schema.DateTimeUtcFromString)
)

const Metadata = Schema.Record(Schema.String, Schema.Unknown)
const Names = Schema.Array(Schema.String)

/** An asset as ComfyUI answers with it, fields without a value left out. */
export const RawAsset = Schema.Struct({
  id: AssetId,
  name: Schema.String,
  hash: NullAsMissing(AssetHash),
  loader_path: NullAsMissing(Schema.String),
  display_name: NullAsMissing(Schema.String),
  is_immutable: Schema.Boolean,
  size: NullAsMissing(Schema.Int),
  mime_type: NullAsMissing(Schema.String),
  tags: Names,
  preview_url: NullAsMissing(Schema.String),
  preview_id: NullAsMissing(AssetId),
  user_metadata: Metadata,
  metadata: NullAsMissing(Metadata),
  job_id: NullAsMissing(PromptId),
  created_at: ComfyTime,
  updated_at: ComfyTime,
  last_access_time: NullAsMissing(ComfyTime)
})

/** What an upload and `from-hash` answer. */
export const RawCreatedAsset = Schema.Struct({ ...RawAsset.fields, created_new: Schema.Boolean })

/** `GET /api/assets`. */
export const RawAssetsPage = Schema.Struct({
  assets: Schema.Array(RawAsset),
  total: Schema.Int,
  has_more: Schema.Boolean,
  next_cursor: NullAsMissing(Schema.String)
})

/** `GET /api/tags`. */
export const RawAssetTagsPage = Schema.Struct({
  tags: Schema.Array(TagCount),
  total: Schema.Int,
  has_more: Schema.Boolean
})

/** `GET /api/assets/tags/refine`. */
export const RawTagHistogram = Schema.Struct({
  tag_counts: Schema.Record(Schema.String, Schema.Int)
})

/** `POST /api/assets/{id}/tags`. */
export const RawTagsAdded = Schema.Struct({ added: Names, already_present: Names, total_tags: Names })

/** `DELETE /api/assets/{id}/tags`. */
export const RawTagsRemoved = Schema.Struct({
  removed: Names,
  not_present: Names,
  total_tags: Names,
  protected: Names
})

/** How the Assets API says why it refused a request. */
export const AssetRefusal = Schema.Struct({
  error: Schema.Struct({ code: Schema.String, message: Schema.String })
})

export const toAsset = (raw: typeof RawAsset.Type): Asset => ({
  id: raw.id,
  name: raw.name,
  hash: raw.hash,
  loaderPath: raw.loader_path,
  displayName: raw.display_name,
  isImmutable: raw.is_immutable,
  size: raw.size,
  mimeType: raw.mime_type,
  tags: raw.tags,
  previewUrl: raw.preview_url,
  previewId: raw.preview_id,
  userMetadata: raw.user_metadata,
  metadata: raw.metadata,
  promptId: raw.job_id,
  createdAt: raw.created_at,
  updatedAt: raw.updated_at,
  lastAccessedAt: raw.last_access_time
})

export const toCreatedAsset = (raw: typeof RawCreatedAsset.Type): CreatedAsset => ({
  ...toAsset(raw),
  createdNew: raw.created_new
})

export const toAssetsPage = (raw: typeof RawAssetsPage.Type): AssetsPage => ({
  assets: Array.map(raw.assets, (asset) => toAsset(asset)),
  total: raw.total,
  hasMore: raw.has_more,
  nextCursor: raw.next_cursor
})

/** The most used first, and those used as much by name, as ComfyUI lists them. */
export const byTagUse: Order.Order<TagCount> = Order.combine(
  Order.flip(Order.mapInput(Order.Number, (tag: TagCount) => tag.count)),
  Order.mapInput(String.Order, (tag: TagCount) => tag.name)
)

export const toRefinedTags = (raw: typeof RawTagHistogram.Type): ReadonlyArray<TagCount> =>
  Array.sort(
    Array.map(Record.toEntries(raw.tag_counts), ([name, count]): TagCount => ({ name, count })),
    byTagUse
  )

export const toAssetTagsPage = (raw: typeof RawAssetTagsPage.Type): AssetTagsPage => ({
  tags: raw.tags,
  total: raw.total,
  hasMore: raw.has_more
})

export const toTagsAdded = (raw: typeof RawTagsAdded.Type): AssetTagsAdded => ({
  added: raw.added,
  alreadyPresent: raw.already_present,
  totalTags: raw.total_tags
})

export const toTagsRemoved = (raw: typeof RawTagsRemoved.Type): AssetTagsRemoved => ({
  removed: raw.removed,
  notPresent: raw.not_present,
  totalTags: raw.total_tags,
  protected: raw.protected
})
