/**
 * The events ComfyUI sends over its WebSocket (`/ws?clientId=...`), decoded.
 *
 * ComfyUI sends JSON text frames `{ type, data }` and binary frames for
 * preview images. `decodeFrame` turns one frame into a `ServerEvent`, or
 * `None` for frames this client does not use (custom node events, text
 * frames, unknown types). Shapes follow ComfyUI's `server.py`,
 * `execution.py` and `main.py`; keys ComfyUI adds per workflow are ignored.
 *
 * Prompt events (`ExecutionStart` to `ExecutionInterrupted`) reach only the
 * socket whose client id queued the prompt; `Status` goes to every socket.
 * `Connected` is not ComfyUI's: the connection emits it each time the socket
 * (re)connects, since events sent while it was down are lost.
 *
 * @since 0.0.0
 */
import { Option, Schema, SchemaGetter } from "effect"
import { NodeOutput } from "./ComfyRpcs.ts"

/**
 * @since 0.0.0
 * @category models
 */
export const ServerEvent = Schema.TaggedUnion({
  Connected: {},
  Status: { queueRemaining: Schema.Finite },
  ExecutionStart: { promptId: Schema.String },
  ExecutionCached: { promptId: Schema.String, nodes: Schema.Array(Schema.String) },
  Executing: { promptId: Schema.optional(Schema.String), node: Schema.NullOr(Schema.String) },
  Progress: {
    promptId: Schema.optional(Schema.String),
    node: Schema.NullOr(Schema.String),
    value: Schema.Finite,
    max: Schema.Finite
  },
  Preview: {
    promptId: Schema.optional(Schema.String),
    node: Schema.optional(Schema.String),
    format: Schema.Literals(["jpeg", "png"]),
    image: Schema.Uint8Array
  },
  Executed: { promptId: Schema.String, node: Schema.String, output: Schema.NullOr(NodeOutput) },
  ExecutionSuccess: { promptId: Schema.String },
  ExecutionError: {
    promptId: Schema.String,
    nodeId: Schema.optional(Schema.String),
    nodeType: Schema.optional(Schema.String),
    exceptionType: Schema.String,
    message: Schema.String,
    /** An `ExecutionBlocker` reported a message; the run carries on. */
    blocked: Schema.Boolean
  },
  ExecutionInterrupted: { promptId: Schema.String, nodeId: Schema.optional(Schema.String) }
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

const orUndefined = (value: string | null | undefined): string | undefined => value ?? undefined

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

const PromptId = Schema.Struct({ prompt_id: Schema.String })

// A text frame of a kind this client uses. Anything else fails to decode and is skipped.
const TextFrame = Schema.fromJsonString(
  Schema.Union([
    message(
      "status",
      Schema.Struct({ status: Schema.Struct({ exec_info: Schema.Struct({ queue_remaining: Schema.Finite }) }) }),
      (data) => ServerEvent.cases.Status.make({ queueRemaining: data.status.exec_info.queue_remaining })
    ),
    message("execution_start", PromptId, (data) => ServerEvent.cases.ExecutionStart.make({ promptId: data.prompt_id })),
    message(
      "execution_cached",
      Schema.Struct({ prompt_id: Schema.String, nodes: Schema.Array(Schema.String) }),
      (data) => ServerEvent.cases.ExecutionCached.make({ promptId: data.prompt_id, nodes: data.nodes })
    ),
    message(
      "executing",
      Schema.Struct({ prompt_id: Schema.optional(Schema.String), node: Schema.NullOr(Schema.String) }),
      (data) => ServerEvent.cases.Executing.make({ promptId: data.prompt_id, node: data.node })
    ),
    message(
      "progress",
      Schema.Struct({
        prompt_id: Schema.optional(Schema.String),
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
      "executed",
      Schema.Struct({ prompt_id: Schema.String, node: Schema.String, output: Schema.NullOr(NodeOutput) }),
      (data) => ServerEvent.cases.Executed.make({ promptId: data.prompt_id, node: data.node, output: data.output })
    ),
    message("execution_success", PromptId, (data) =>
      ServerEvent.cases.ExecutionSuccess.make({ promptId: data.prompt_id })
    ),
    message(
      "execution_error",
      Schema.Struct({
        prompt_id: Schema.String,
        node_id: Schema.optional(Schema.NullOr(Schema.String)),
        node_type: Schema.optional(Schema.NullOr(Schema.String)),
        exception_type: Schema.String,
        exception_message: Schema.String
      }),
      (data) =>
        ServerEvent.cases.ExecutionError.make({
          promptId: data.prompt_id,
          nodeId: orUndefined(data.node_id),
          nodeType: orUndefined(data.node_type),
          exceptionType: data.exception_type,
          message: data.exception_message,
          blocked: data.exception_type === "ExecutionBlocked"
        })
    ),
    message(
      "execution_interrupted",
      Schema.Struct({ prompt_id: Schema.String, node_id: Schema.optional(Schema.NullOr(Schema.String)) }),
      (data) =>
        ServerEvent.cases.ExecutionInterrupted.make({ promptId: data.prompt_id, nodeId: orUndefined(data.node_id) })
    )
  ])
)

const decodeText = Schema.decodeUnknownOption(TextFrame)

const PreviewMetadata = Schema.fromJsonString(
  Schema.Struct({
    prompt_id: Schema.String,
    node_id: Schema.String,
    display_node_id: Schema.optional(Schema.String),
    image_type: Schema.optional(Schema.String)
  })
)

// Binary frames start with a big-endian u32 event type (ComfyUI's protocol.py).
const PREVIEW_IMAGE = 1
const PREVIEW_IMAGE_WITH_METADATA = 4
const PNG = 2

const utf8 = new TextDecoder()

const decodeBinary = (bytes: Uint8Array): Option.Option<ServerEvent> => {
  if (bytes.length < 8) {
    return Option.none()
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const type = view.getUint32(0)
  if (type === PREVIEW_IMAGE) {
    return Option.some(
      ServerEvent.cases.Preview.make({
        format: view.getUint32(4) === PNG ? "png" : "jpeg",
        image: bytes.slice(8)
      })
    )
  }
  if (type === PREVIEW_IMAGE_WITH_METADATA) {
    const length = view.getUint32(4)
    const end = 8 + length
    if (end > bytes.length) {
      return Option.none()
    }
    return Option.map(Schema.decodeOption(PreviewMetadata)(utf8.decode(bytes.subarray(8, end))), (meta) =>
      ServerEvent.cases.Preview.make({
        promptId: meta.prompt_id,
        node: meta.display_node_id ?? meta.node_id,
        format: meta.image_type === "image/png" ? "png" : "jpeg",
        image: bytes.slice(end)
      })
    )
  }
  return Option.none()
}

/**
 * Decodes one WebSocket frame from ComfyUI.
 *
 * @since 0.0.0
 * @category decoding
 */
export const decodeFrame = (frame: string | Uint8Array): Option.Option<ServerEvent> =>
  typeof frame === "string" ? decodeText(frame) : decodeBinary(frame)
