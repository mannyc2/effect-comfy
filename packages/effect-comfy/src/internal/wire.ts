/**
 * ComfyUI's HTTP shapes, and how they become the contract's values. Pure:
 * `ComfyHandlers` does the requests, this module reads their bodies.
 */
import { Array, DateTime, Effect, Equivalence, Option, Order, Record, Result, Schema, String } from "effect"
import {
  GalleryEntry,
  type GalleryName,
  HistoryEntry,
  ImageRef,
  NodeOutput,
  PromptId,
  type Queue,
  type QueueEntry,
  Queued,
  type WorkflowEntry,
  WorkflowPath
} from "../ComfySchema.ts"
import { PromptValidationError } from "../ComfyError.ts"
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
