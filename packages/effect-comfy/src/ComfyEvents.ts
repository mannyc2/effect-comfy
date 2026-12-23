/**
 * The events ComfyUI sends over its WebSocket (`/ws?clientId=...`), decoded.
 *
 * ComfyUI sends JSON text frames `{ type, data }` and binary frames for
 * preview images. `decodeFrame` turns one frame into a `ServerEvent`, or
 * `None` for frames this client does not use (messages it cannot read,
 * ComfyUI's answer to `featureFlags`, which `GetFeatures` reads, and previews
 * without the prompt and node they belong to, which servers send when they do
 * not support `featureFlags`). Shapes follow ComfyUI's `server.py`,
 * `execution.py` and `main.py`; keys ComfyUI adds per workflow are ignored.
 *
 * `ExecutionBlocked` is ComfyUI's `execution_error` with the exception type
 * `ExecutionBlocked`: an `ExecutionBlocker` reported a message, and the run
 * carries on.
 *
 * Prompt events (`ExecutionStart` to `ExecutionInterrupted`) reach only the
 * socket whose client id queued the prompt; `Status` goes to every socket.
 * `Connected` is not ComfyUI's: the connection emits it each time the socket
 * (re)connects, since events sent while it was down are lost.
 *
 * `Logs` carries what ComfyUI wrote to its console since it last sent one,
 * and reaches only a socket whose client id subscribed to its log
 * (`PATCH /internal/logs/subscribe`, as `SubscribeLogs` does). The log can
 * hold prompts and file paths, so the `Events` procedure leaves it out.
 *
 * `Other` is a JSON message of a type this module does not know, as it came: one a
 * custom node sends with `PromptServer.instance.send_sync(type, data)`, or one
 * a newer ComfyUI added. A message without data has `null`. Read its `data` with a `Schema` of your own. The
 * `Events` procedure gives it when asked for `other`. A message of a type
 * this module knows, in a shape it does not, is skipped, not an `Other`.
 *
 * @since 0.0.0
 */
import { Array, Option, Predicate, Record, Schema, SchemaGetter } from "effect"
import { LogEntry, NodeExecutionState, NodeOutput, NodeProgress, PromptId } from "./ComfySchema.ts"
import { RawLogEntries } from "./internal/logEntries.ts"
import { NullAsMissing } from "./internal/nullAsMissing.ts"

// The node that raised, as ComfyUI reports it.
const raised = {
  promptId: PromptId,
  nodeId: Schema.optional(Schema.String),
  nodeType: Schema.optional(Schema.String),
  message: Schema.String
}

/**
 * @since 0.0.0
 * @category models
 */
export const ServerEvent = Schema.TaggedUnion({
  Connected: {},
  Status: { queueRemaining: Schema.Finite },
  ExecutionStart: { promptId: PromptId },
  ExecutionCached: { promptId: PromptId, nodes: Schema.Array(Schema.String) },
  Executing: { promptId: Schema.optional(PromptId), node: Schema.NullOr(Schema.String) },
  Progress: {
    promptId: Schema.optional(PromptId),
    node: Schema.NullOr(Schema.String),
    value: Schema.Finite,
    max: Schema.Finite
  },
  ProgressState: {
    promptId: PromptId,
    nodes: Schema.Record(Schema.String, NodeProgress)
  },
  Preview: {
    promptId: PromptId,
    node: Schema.String,
    format: Schema.Literals(["jpeg", "png"]),
    image: Schema.Uint8Array
  },
  Executed: { promptId: PromptId, node: Schema.String, output: Schema.NullOr(NodeOutput) },
  ExecutionSuccess: { promptId: PromptId },
  ExecutionError: { ...raised, exceptionType: Schema.String },
  ExecutionBlocked: raised,
  ExecutionInterrupted: { promptId: PromptId, nodeId: Schema.optional(Schema.String) },
  Logs: { entries: Schema.Array(LogEntry) },
  Other: { type: Schema.String, data: Schema.Unknown }
})

/**
 * @since 0.0.0
 * @category models
 */
export type ServerEvent = typeof ServerEvent.Type

/**
 * The message a client sends first, so previews arrive with the prompt and
 * node they belong to (binary type 4 instead of 1).
 *
 * @since 0.0.0
 * @category constants
 */
export const featureFlags = '{"type":"feature_flags","data":{"supports_preview_metadata":true}}'

// The exception type of an `ExecutionBlocker`'s message, which does not end the run.
const BLOCKED = "ExecutionBlocked"

// One kind of text message, `{ type, data }`, decoded into its `ServerEvent`.
// Events are only read from ComfyUI, never sent, so encoding is forbidden.
const message = <const Type extends string, Data>(
  type: Type,
  data: Schema.Codec<Data, unknown>,
  toEvent: (data: Data) => ServerEvent
) =>
  Schema.Struct({ type: Schema.Literal(type), data }).pipe(
    Schema.decodeTo(Schema.toType(ServerEvent), {
      decode: SchemaGetter.transform((decoded) => toEvent(decoded.data)),
      encode: SchemaGetter.forbidden(() => "ComfyUI's events are only decoded")
    })
  )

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

// A text frame of a kind this client uses.
const TextFrame = Schema.fromJsonString(
  Schema.Union([
    message(
      "status",
      Schema.Struct({ status: Schema.Struct({ exec_info: Schema.Struct({ queue_remaining: Schema.Finite }) }) }),
      (data) => ServerEvent.cases.Status.make({ queueRemaining: data.status.exec_info.queue_remaining })
    ),
    message("execution_start", PromptOnly, (data) =>
      ServerEvent.cases.ExecutionStart.make({ promptId: data.prompt_id })
    ),
    message("execution_cached", Schema.Struct({ prompt_id: PromptId, nodes: Schema.Array(Schema.String) }), (data) =>
      ServerEvent.cases.ExecutionCached.make({ promptId: data.prompt_id, nodes: data.nodes })
    ),
    message(
      "executing",
      Schema.Struct({ prompt_id: Schema.optional(PromptId), node: Schema.NullOr(Schema.String) }),
      (data) => ServerEvent.cases.Executing.make({ promptId: data.prompt_id, node: data.node })
    ),
    message(
      "progress",
      Schema.Struct({
        prompt_id: Schema.optional(PromptId),
        node: Schema.optional(Schema.NullOr(Schema.String)),
        value: Schema.Finite,
        max: Schema.Finite
      }),
      (data) =>
        ServerEvent.cases.Progress.make({
          promptId: data.prompt_id,
          node: data.node ?? null,
          value: data.value,
          max: data.max
        })
    ),
    message(
      "progress_state",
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
    message(
      "executed",
      Schema.Struct({ prompt_id: PromptId, node: Schema.String, output: Schema.NullOr(NodeOutput) }),
      (data) => ServerEvent.cases.Executed.make({ promptId: data.prompt_id, node: data.node, output: data.output })
    ),
    message("execution_success", PromptOnly, (data) =>
      ServerEvent.cases.ExecutionSuccess.make({ promptId: data.prompt_id })
    ),
    message(
      "execution_error",
      Schema.Struct({
        prompt_id: PromptId,
        node_id: NullAsMissing(Schema.String),
        node_type: NullAsMissing(Schema.String),
        exception_type: Schema.String,
        exception_message: Schema.String
      }),
      (data) =>
        data.exception_type === BLOCKED
          ? ServerEvent.cases.ExecutionBlocked.make({
              promptId: data.prompt_id,
              nodeId: data.node_id,
              nodeType: data.node_type,
              message: data.exception_message
            })
          : ServerEvent.cases.ExecutionError.make({
              promptId: data.prompt_id,
              nodeId: data.node_id,
              nodeType: data.node_type,
              exceptionType: data.exception_type,
              message: data.exception_message
            })
    ),
    message(
      "execution_interrupted",
      Schema.Struct({ prompt_id: PromptId, node_id: NullAsMissing(Schema.String) }),
      (data) => ServerEvent.cases.ExecutionInterrupted.make({ promptId: data.prompt_id, nodeId: data.node_id })
    ),
    message("logs", RawLogEntries, (data) => ServerEvent.cases.Logs.make({ entries: data.entries }))
  ])
)

const decodeKnown = Schema.decodeUnknownOption(TextFrame)

// The types `TextFrame` reads, and the one skipped on purpose: a message of
// one of them that `TextFrame` cannot read is not an `Other`.
const known = [
  "status",
  "execution_start",
  "execution_cached",
  "executing",
  "progress",
  "progress_state",
  "executed",
  "execution_success",
  "execution_error",
  "execution_interrupted",
  "logs",
  "feature_flags"
]

const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.String, data: Schema.optionalKey(Schema.Unknown) }))
)

const decodeText = (frame: string): Option.Option<ServerEvent> =>
  Option.orElse(decodeKnown(frame), () =>
    Option.map(
      Option.filter(decodeMessage(frame), ({ type }) => !Array.contains(known, type)),
      ({ data, type }) => ServerEvent.cases.Other.make({ type, data: data ?? null })
    )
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
// Type 1, a preview without metadata, is skipped: it says neither the prompt
// nor the node it belongs to.
const PREVIEW_IMAGE_WITH_METADATA = 4

const utf8 = new TextDecoder()

const decodeBinary = (bytes: Uint8Array): Option.Option<ServerEvent> => {
  if (bytes.length < 8) {
    return Option.none()
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = 8 + view.getUint32(4)
  if (view.getUint32(0) !== PREVIEW_IMAGE_WITH_METADATA || end > bytes.length) {
    return Option.none()
  }
  return Option.map(decodeMetadata(utf8.decode(bytes.subarray(8, end))), (meta) =>
    ServerEvent.cases.Preview.make({
      promptId: meta.prompt_id,
      node: meta.display_node_id ?? meta.node_id,
      format: meta.image_type === "image/png" ? "png" : "jpeg",
      image: bytes.slice(end)
    })
  )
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
