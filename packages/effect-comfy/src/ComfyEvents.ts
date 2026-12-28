/**
 * The events ComfyUI sends over its WebSocket (`/ws?clientId=...`), decoded.
 *
 * ComfyUI sends JSON text frames `{ type, data }`, and binary frames for
 * preview images and progress text. `decodeFrame` turns one frame into a
 * `ServerEvent`, or `None` for one it cannot read. Every message ComfyUI 0.50.0
 * sends has a case of its own. Shapes follow ComfyUI's source; keys ComfyUI
 * adds per workflow are ignored.
 *
 * `ExecutionBlocked` is ComfyUI's `execution_error` with the exception type
 * `ExecutionBlocked`: an `ExecutionBlocker` reported a message, and the run
 * carries on.
 *
 * Prompt events (`ExecutionStart` to `ExecutionInterrupted`, and the `Chat`
 * ones) reach only the socket whose client id queued the prompt; `Status`, the
 * `Assets` events, `AssetExport` and `AgentStatus` go to every socket.
 * `Connected` is not ComfyUI's: the connection emits it each time the socket
 * (re)connects, since events sent while it was down are lost.
 *
 * `Logs` carries what ComfyUI wrote to its console since it last sent one,
 * and reaches only a socket whose client id subscribed to its log
 * (`PATCH /internal/logs/subscribe`, as `SubscribeLogs` does). The log can
 * hold prompts and file paths, so the `Events` procedure leaves it out.
 *
 * `Preview` says which prompt and node an image belongs to, and
 * `UnlabeledPreview` is an image without them: ComfyUI sends those until it has
 * read this client's `featureFlags`, as does one too old to know them.
 *
 * `ProgressText` is the text a running node shows on itself, such as what a
 * language model has written so far, whole each time. Many nodes send theirs
 * to every socket, so check whose prompt it is for; ComfyUI before 0.48.0 does
 * not say.
 *
 * `FeatureFlags` is ComfyUI's answer to `featureFlags`, once per connection.
 *
 * The `AssetsSeed` events report ComfyUI's scan of its model, input and output
 * folders: a `fast` pass that lists files, then an `enrich` pass that reads
 * them. `AssetExport` reports an archive ComfyUI is making of some assets.
 * `AgentStatus` is the state of the agent `--enable-agent` starts.
 *
 * `ChatWaiting` says that a run is stopped at a `Chat Input` node until
 * `POST /chat/input` answers its `requestId`; `ChatInputClosed` that it no
 * longer waits. `ChatOutput` is a message added to the chat.
 *
 * `Other` is a JSON message of a type this module does not know, as it came: one a
 * custom node sends with `PromptServer.instance.send_sync(type, data)`, or one
 * a newer ComfyUI added. A message without data has `null`. Read its `data`
 * with a `Schema` of your own. A message of a type this module knows, in a
 * shape it does not, is skipped, not an `Other`.
 *
 * @since 0.0.0
 */
import { Array, Option, Predicate, Record, Schema } from "effect"
import {
  ChatMessage,
  LogEntry,
  NodeExecutionState,
  NodeOutput,
  NodeProgress,
  PromptId,
  ServerFeatures
} from "./ComfySchema.ts"
import { ExceptionMessage, failureText } from "./internal/exceptionMessage.ts"
import { RawLogEntries } from "./internal/logEntries.ts"
import { NullAsMissing } from "./internal/nullAsMissing.ts"
import { fromPythonJson } from "./internal/pythonJson.ts"
import { RawServerFeatures } from "./internal/serverFeatures.ts"

// The node that raised, as ComfyUI reports it.
const raised = {
  promptId: PromptId,
  nodeId: Schema.optional(Schema.String),
  classType: Schema.optional(Schema.String),
  message: Schema.String
}

const ImageFormat = Schema.Literals(["jpeg", "png"])

// The messages of an asset scan whose data an event has as ComfyUI sends it.
const Roots = Schema.Array(Schema.String)
const seedStarted = {
  phase: Schema.Literals(["fast", "enrich"]),
  roots: Roots,
  total: Schema.optional(Schema.Finite)
}
const seedProgress = {
  phase: Schema.Literals(["fast", "enrich"]),
  scanned: Schema.optional(Schema.Finite),
  total: Schema.optional(Schema.Finite),
  created: Schema.optional(Schema.Finite),
  enriched: Schema.optional(Schema.Finite)
}
const seedFastComplete = {
  roots: Roots,
  created: Schema.Finite,
  skipped: Schema.Finite,
  total: Schema.Finite
}
const seedEnrichComplete = { roots: Roots, enriched: Schema.Finite }
const seedCancelled = { scanned: Schema.Finite, total: Schema.Finite, created: Schema.Finite }
const seedError = { message: Schema.String }

/**
 * @since 0.0.0
 * @category models
 */
export const ServerEvent = Schema.TaggedUnion({
  Connected: {},
  Status: { queueRemaining: Schema.Finite },
  ExecutionStart: { promptId: PromptId },
  ExecutionCached: { promptId: PromptId, nodes: Schema.Array(Schema.String) },
  Executing: { promptId: Schema.optional(PromptId), nodeId: Schema.NullOr(Schema.String) },
  Progress: {
    promptId: Schema.optional(PromptId),
    nodeId: Schema.NullOr(Schema.String),
    value: Schema.Finite,
    max: Schema.Finite
  },
  ProgressState: {
    promptId: PromptId,
    nodes: Schema.Record(Schema.String, NodeProgress)
  },
  Preview: {
    promptId: PromptId,
    nodeId: Schema.String,
    format: ImageFormat,
    image: Schema.Uint8Array
  },
  UnlabeledPreview: { format: ImageFormat, image: Schema.Uint8Array },
  ProgressText: { promptId: Schema.optional(PromptId), nodeId: Schema.String, text: Schema.String },
  Executed: { promptId: PromptId, nodeId: Schema.String, output: Schema.NullOr(NodeOutput) },
  ExecutionSuccess: { promptId: PromptId },
  ExecutionError: { ...raised, exceptionType: Schema.String },
  ExecutionBlocked: raised,
  ExecutionInterrupted: { promptId: PromptId, nodeId: Schema.optional(Schema.String) },
  Logs: { entries: Schema.Array(LogEntry) },
  FeatureFlags: { features: ServerFeatures },
  AssetsSeedStarted: seedStarted,
  AssetsSeedProgress: seedProgress,
  AssetsSeedFastComplete: seedFastComplete,
  AssetsSeedEnrichComplete: seedEnrichComplete,
  AssetsSeedCompleted: {
    phase: Schema.Literals(["fast", "enrich", "full"]),
    total: Schema.Finite,
    created: Schema.Finite,
    enriched: Schema.Finite,
    skipped: Schema.Finite,
    elapsedSeconds: Schema.Finite
  },
  AssetsSeedCancelled: seedCancelled,
  AssetsSeedPaused: {},
  AssetsSeedResumed: {},
  AssetsSeedError: seedError,
  AssetExport: {
    taskId: Schema.String,
    status: Schema.Literals(["created", "running", "completed", "failed"]),
    progress: Schema.Finite,
    assetsTotal: Schema.Finite,
    assetsAttempted: Schema.Finite,
    assetsFailed: Schema.Finite,
    bytesTotal: Schema.Finite,
    bytesProcessed: Schema.Finite,
    exportName: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
    usedJobTimeFallback: Schema.Boolean
  },
  AgentStatus: {
    state: Schema.String,
    reason: Schema.optional(Schema.String),
    frontendOutdated: Schema.Boolean
  },
  ChatWaiting: {
    promptId: PromptId,
    requestId: Schema.String,
    nodeId: Schema.String,
    inputNodeId: Schema.String,
    generatorNodeId: Schema.String,
    filename: Schema.String,
    history: Schema.Array(ChatMessage),
    assetsEnabled: Schema.Boolean
  },
  ChatInputClosed: { promptId: PromptId, requestId: Schema.String, nodeId: Schema.String },
  ChatOutput: { promptId: PromptId, nodeId: Schema.String, message: ChatMessage },
  Other: { type: Schema.String, data: Schema.Unknown }
})

/**
 * @since 0.0.0
 * @category models
 */
export type ServerEvent = typeof ServerEvent.Type

/**
 * The message a client sends first, so previews arrive with the prompt and
 * node they belong to (binary type 4 instead of 1), and progress text with its
 * prompt.
 *
 * @since 0.0.0
 * @category constants
 */
export const featureFlags =
  '{"type":"feature_flags","data":{"supports_preview_metadata":true,"supports_progress_text_metadata":true}}'

// The exception type of an `ExecutionBlocker`'s message, which does not end the run.
const BLOCKED = "ExecutionBlocked"

// One type of text message: its data as ComfyUI sends it, and the event it is.
const message = <Data>(data: Schema.Codec<Data, unknown>, toEvent: (data: Data) => ServerEvent) => {
  const decode = Schema.decodeUnknownOption(data)
  return (sent: unknown): Option.Option<ServerEvent> => Option.map(decode(sent), (read) => toEvent(read))
}

const PromptOnly = Schema.Struct({ prompt_id: PromptId })

const RawNodeProgress = Schema.Struct({
  value: Schema.Finite,
  max: Schema.Finite,
  state: NodeExecutionState,
  node_id: NullAsMissing(Schema.String),
  display_node_id: NullAsMissing(Schema.String),
  parent_node_id: NullAsMissing(Schema.String),
  real_node_id: NullAsMissing(Schema.String)
})

const RawChatMessage = Schema.Struct({
  message_id: Schema.String,
  kind: ChatMessage.fields.kind,
  text: Schema.String,
  replacements: NullAsMissing(ChatMessage.fields.replacements),
  media_tags: NullAsMissing(ChatMessage.fields.mediaTags)
})

const chatMessage = (raw: typeof RawChatMessage.Type): ChatMessage => ({
  messageId: raw.message_id,
  kind: raw.kind,
  text: raw.text,
  replacements: raw.replacements ?? [],
  mediaTags: raw.media_tags ?? []
})

// The messages ComfyUI sends, by type.
const messages: Readonly<Record<string, ReturnType<typeof message>>> = {
  status: message(
    Schema.Struct({ status: Schema.Struct({ exec_info: Schema.Struct({ queue_remaining: Schema.Finite }) }) }),
    (data) => ServerEvent.cases.Status.make({ queueRemaining: data.status.exec_info.queue_remaining })
  ),
  execution_start: message(PromptOnly, (data) => ServerEvent.cases.ExecutionStart.make({ promptId: data.prompt_id })),
  execution_cached: message(Schema.Struct({ prompt_id: PromptId, nodes: Schema.Array(Schema.String) }), (data) =>
    ServerEvent.cases.ExecutionCached.make({ promptId: data.prompt_id, nodes: data.nodes })
  ),
  executing: message(
    Schema.Struct({ prompt_id: Schema.optional(PromptId), node: Schema.NullOr(Schema.String) }),
    (data) => ServerEvent.cases.Executing.make({ promptId: data.prompt_id, nodeId: data.node })
  ),
  progress: message(
    Schema.Struct({
      prompt_id: Schema.optional(PromptId),
      node: Schema.optional(Schema.NullOr(Schema.String)),
      value: Schema.Finite,
      max: Schema.Finite
    }),
    (data) =>
      ServerEvent.cases.Progress.make({
        promptId: data.prompt_id,
        nodeId: data.node ?? null,
        value: data.value,
        max: data.max
      })
  ),
  progress_state: message(
    Schema.Struct({
      prompt_id: PromptId,
      nodes: Schema.Record(Schema.String, RawNodeProgress)
    }),
    (data) =>
      ServerEvent.cases.ProgressState.make({
        promptId: data.prompt_id,
        nodes: Record.map(data.nodes, (entry, key) => ({
          nodeId: entry.node_id ?? key,
          ...(entry.display_node_id === undefined ? {} : { displayNodeId: entry.display_node_id }),
          ...(entry.parent_node_id === undefined ? {} : { parentNodeId: entry.parent_node_id }),
          ...(entry.real_node_id === undefined ? {} : { realNodeId: entry.real_node_id }),
          state: entry.state,
          value: entry.value,
          max: entry.max
        }))
      })
  ),
  executed: message(
    Schema.Struct({ prompt_id: PromptId, node: Schema.String, output: Schema.NullOr(NodeOutput) }),
    (data) => ServerEvent.cases.Executed.make({ promptId: data.prompt_id, nodeId: data.node, output: data.output })
  ),
  execution_success: message(PromptOnly, (data) =>
    ServerEvent.cases.ExecutionSuccess.make({ promptId: data.prompt_id })
  ),
  execution_error: message(
    Schema.Struct({
      prompt_id: PromptId,
      node_id: NullAsMissing(Schema.String),
      node_type: NullAsMissing(Schema.String),
      exception_type: Schema.String,
      exception_message: ExceptionMessage
    }),
    (data) =>
      data.exception_type === BLOCKED
        ? ServerEvent.cases.ExecutionBlocked.make({
            promptId: data.prompt_id,
            nodeId: data.node_id,
            classType: data.node_type,
            message: data.exception_message
          })
        : ServerEvent.cases.ExecutionError.make({
            promptId: data.prompt_id,
            nodeId: data.node_id,
            classType: data.node_type,
            exceptionType: data.exception_type,
            message: failureText(data.exception_message, data.exception_type)
          })
  ),
  execution_interrupted: message(
    Schema.Struct({ prompt_id: PromptId, node_id: NullAsMissing(Schema.String) }),
    (data) => ServerEvent.cases.ExecutionInterrupted.make({ promptId: data.prompt_id, nodeId: data.node_id })
  ),
  logs: message(RawLogEntries, (data) => ServerEvent.cases.Logs.make({ entries: data.entries })),
  feature_flags: message(RawServerFeatures, (features) => ServerEvent.cases.FeatureFlags.make({ features })),
  "assets.seed.started": message(Schema.Struct(seedStarted), (data) => ServerEvent.cases.AssetsSeedStarted.make(data)),
  "assets.seed.progress": message(Schema.Struct(seedProgress), (data) =>
    ServerEvent.cases.AssetsSeedProgress.make(data)
  ),
  "assets.seed.fast_complete": message(Schema.Struct(seedFastComplete), (data) =>
    ServerEvent.cases.AssetsSeedFastComplete.make(data)
  ),
  "assets.seed.enrich_complete": message(Schema.Struct(seedEnrichComplete), (data) =>
    ServerEvent.cases.AssetsSeedEnrichComplete.make(data)
  ),
  "assets.seed.completed": message(
    Schema.Struct({
      phase: ServerEvent.cases.AssetsSeedCompleted.fields.phase,
      total: Schema.Finite,
      created: Schema.Finite,
      enriched: Schema.Finite,
      skipped: Schema.Finite,
      elapsed: Schema.Finite
    }),
    ({ elapsed, ...data }) => ServerEvent.cases.AssetsSeedCompleted.make({ ...data, elapsedSeconds: elapsed })
  ),
  "assets.seed.cancelled": message(Schema.Struct(seedCancelled), (data) =>
    ServerEvent.cases.AssetsSeedCancelled.make(data)
  ),
  "assets.seed.paused": message(Schema.Struct({}), () => ServerEvent.cases.AssetsSeedPaused.make({})),
  "assets.seed.resumed": message(Schema.Struct({}), () => ServerEvent.cases.AssetsSeedResumed.make({})),
  "assets.seed.error": message(Schema.Struct(seedError), (data) => ServerEvent.cases.AssetsSeedError.make(data)),
  asset_export: message(
    Schema.Struct({
      task_id: Schema.String,
      status: ServerEvent.cases.AssetExport.fields.status,
      progress: Schema.Finite,
      assets_total: Schema.Finite,
      assets_attempted: Schema.Finite,
      assets_failed: Schema.Finite,
      bytes_total: Schema.Finite,
      bytes_processed: Schema.Finite,
      export_name: NullAsMissing(Schema.String),
      error: NullAsMissing(Schema.String),
      used_job_time_fallback: NullAsMissing(Schema.Boolean)
    }),
    (data) =>
      ServerEvent.cases.AssetExport.make({
        taskId: data.task_id,
        status: data.status,
        progress: data.progress,
        assetsTotal: data.assets_total,
        assetsAttempted: data.assets_attempted,
        assetsFailed: data.assets_failed,
        bytesTotal: data.bytes_total,
        bytesProcessed: data.bytes_processed,
        exportName: data.export_name,
        error: data.error,
        usedJobTimeFallback: data.used_job_time_fallback ?? false
      })
  ),
  agent_status: message(
    Schema.Struct({
      state: Schema.String,
      reason: NullAsMissing(Schema.String),
      frontend_outdated: NullAsMissing(Schema.Boolean)
    }),
    (data) =>
      ServerEvent.cases.AgentStatus.make({
        state: data.state,
        reason: data.reason,
        frontendOutdated: data.frontend_outdated ?? false
      })
  ),
  "chat.waiting": message(
    Schema.Struct({
      prompt_id: PromptId,
      request_id: Schema.String,
      node_id: Schema.String,
      input_node_id: Schema.String,
      generator_node_id: Schema.String,
      filename: Schema.String,
      history: Schema.Array(RawChatMessage),
      assets_enabled: Schema.Boolean
    }),
    (data) =>
      ServerEvent.cases.ChatWaiting.make({
        promptId: data.prompt_id,
        requestId: data.request_id,
        nodeId: data.node_id,
        inputNodeId: data.input_node_id,
        generatorNodeId: data.generator_node_id,
        filename: data.filename,
        history: Array.map(data.history, (entry) => chatMessage(entry)),
        assetsEnabled: data.assets_enabled
      })
  ),
  "chat.input_closed": message(
    Schema.Struct({ prompt_id: PromptId, request_id: Schema.String, node_id: Schema.String }),
    (data) =>
      ServerEvent.cases.ChatInputClosed.make({
        promptId: data.prompt_id,
        requestId: data.request_id,
        nodeId: data.node_id
      })
  ),
  "chat.output": message(
    Schema.Struct({ ...RawChatMessage.fields, prompt_id: PromptId, node_id: Schema.String }),
    (data) =>
      ServerEvent.cases.ChatOutput.make({
        promptId: data.prompt_id,
        nodeId: data.node_id,
        message: chatMessage(data)
      })
  )
}

const decodeMessage = Schema.decodeOption(
  fromPythonJson(Schema.Struct({ type: Schema.String, data: Schema.optionalKey(Schema.Unknown) }))
)

const decodeText = (frame: string): Option.Option<ServerEvent> =>
  Option.flatMap(decodeMessage(frame), ({ data, type }) =>
    Option.match(Record.get(messages, type), {
      onNone: () => Option.some(ServerEvent.cases.Other.make({ type, data: data ?? null })),
      onSome: (read) => read(data)
    })
  )

const decodeMetadata = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      prompt_id: PromptId,
      node_id: Schema.String,
      display_node_id: Schema.optional(Schema.String),
      image_type: Schema.optional(Schema.String)
    })
  )
)

// Binary frames start with a big-endian u32 event type (ComfyUI's protocol.py).
// Its type 2, an image not yet encoded, never leaves ComfyUI, which sends it as type 1.
const PREVIEW_IMAGE = 1
const TEXT = 3
const PREVIEW_IMAGE_WITH_METADATA = 4

const utf8 = new TextDecoder()

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

// Splits `bytes` after a part that starts with its own length, as a u32.
const splitPrefixed = (bytes: Uint8Array): Option.Option<readonly [part: string, rest: Uint8Array]> => {
  if (bytes.length < 4) {
    return Option.none()
  }
  const end = 4 + viewOf(bytes).getUint32(0)
  return end > bytes.length ? Option.none() : Option.some([utf8.decode(bytes.subarray(4, end)), bytes.subarray(end)])
}

const decodeLabeledPreview = (body: Uint8Array): Option.Option<ServerEvent> =>
  Option.flatMap(splitPrefixed(body), ([json, image]) =>
    Option.map(decodeMetadata(json), (meta) =>
      ServerEvent.cases.Preview.make({
        promptId: meta.prompt_id,
        nodeId: meta.display_node_id ?? meta.node_id,
        format: meta.image_type === "image/png" ? "png" : "jpeg",
        image: image.slice()
      })
    )
  )

// The image formats, by the u32 ComfyUI gives each, and how such a file starts.
const imageFormats = [
  { code: 1, format: "jpeg", signature: [0xff, 0xd8] },
  { code: 2, format: "png", signature: [0x89, 0x50, 0x4e, 0x47] }
] as const

// Custom nodes send frames of this type with bytes of their own before the
// image, so one that does not start as its format does is skipped.
const decodeUnlabeledPreview = (body: Uint8Array): Option.Option<ServerEvent> => {
  if (body.length < 4) {
    return Option.none()
  }
  const code = viewOf(body).getUint32(0)
  const image = body.slice(4)
  return Option.map(
    Array.findFirst(
      imageFormats,
      (kind) => kind.code === code && Array.every(kind.signature, (byte, i) => image[i] === byte)
    ),
    ({ format }) => ServerEvent.cases.UnlabeledPreview.make({ format, image })
  )
}

// A node and its text, with the prompt first from ComfyUI 0.48.0 on. Nothing
// says which form a frame has, but the first byte of a length is 0 and that
// of a text never is, so a text is not taken for a length.
const decodeProgressText = (body: Uint8Array): Option.Option<ServerEvent> =>
  Option.map(splitPrefixed(body), ([first, rest]) =>
    Option.match(splitPrefixed(rest), {
      onNone: () =>
        ServerEvent.cases.ProgressText.make({ promptId: undefined, nodeId: first, text: utf8.decode(rest) }),
      onSome: ([node, text]) =>
        ServerEvent.cases.ProgressText.make({
          // ComfyUI sends an empty prompt id for text sent outside a run.
          promptId: first === "" ? undefined : PromptId.make(first),
          nodeId: node,
          text: utf8.decode(text)
        })
    })
  )

const decodeBinary = (bytes: Uint8Array): Option.Option<ServerEvent> => {
  if (bytes.length < 4) {
    return Option.none()
  }
  const body = bytes.subarray(4)
  switch (viewOf(bytes).getUint32(0)) {
    case PREVIEW_IMAGE:
      return decodeUnlabeledPreview(body)
    case TEXT:
      return decodeProgressText(body)
    case PREVIEW_IMAGE_WITH_METADATA:
      return decodeLabeledPreview(body)
    default:
      return Option.none()
  }
}

/**
 * Decodes one WebSocket frame from ComfyUI.
 *
 * **Example** (Reading a status message, and a custom node's own)
 *
 * ```ts import.meta.vitest
 * import { Option } from "effect"
 * import { ComfyEvents } from "effect-comfy"
 *
 * const status = '{"type":"status","data":{"status":{"exec_info":{"queue_remaining":2}}}}'
 *
 * ComfyEvents.decodeFrame(status) // => Option.some({ _tag: "Status", queueRemaining: 2 })
 * ComfyEvents.decodeFrame('{"type":"crystools.monitor","data":{"cpu":12}}') // => Option.some({ _tag: "Other", type: "crystools.monitor", data: { cpu: 12 } })
 * ComfyEvents.decodeFrame('{"type":"status","data":{}}') // => Option.none()
 * ```
 *
 * @since 0.0.0
 * @category decoding
 */
export const decodeFrame = (frame: string | Uint8Array): Option.Option<ServerEvent> =>
  Predicate.isString(frame) ? decodeText(frame) : decodeBinary(frame)
