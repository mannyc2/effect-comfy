/**
 * The ComfyUI operations as one RPC contract.
 *
 * Every surface (the in-process client, the CLI, the MCP server, an HTTP or
 * WebSocket host for a frontend) is derived from this group, so an operation is
 * defined once: its payload, success, error, description and MCP hints.
 *
 * This module holds the contract only. `ComfyHandlers` implements it against a
 * ComfyUI server; `RpcCli` and `RpcMcp` turn it into a CLI and MCP tools.
 *
 * This is a proof of concept with two operations; see docs/architecture.md for
 * the full shape.
 *
 * @since 0.0.0
 */
import { Schema } from "effect"
import { Tool } from "effect/ai"
import { OpenRpc, Rpc, RpcGroup } from "effect/rpc"

/**
 * The request reached ComfyUI but failed, or its answer could not be read.
 *
 * @since 0.0.0
 * @category errors
 */
export class ComfyRequestError extends Schema.TaggedError<ComfyRequestError, { readonly brand: unique symbol }>()(
  "ComfyRequestError",
  {
    message: Schema.String
  }
) {}

/**
 * ComfyUI rejected a workflow (HTTP 400 from `POST /prompt`). `nodeErrors`
 * is ComfyUI's per-node report, keyed by node id.
 *
 * @since 0.0.0
 * @category errors
 */
export class PromptValidationError extends Schema.TaggedError<
  PromptValidationError,
  { readonly brand: unique symbol }
>()("PromptValidationError", {
  message: Schema.String,
  nodeErrors: Schema.Record(Schema.String, Schema.Unknown)
}) {}

/**
 * A compute device as reported by `GET /system_stats`.
 *
 * @since 0.0.0
 * @category models
 */
export const Device = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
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
    comfyui_version: Schema.optional(Schema.String)
  }),
  devices: Schema.Array(Device)
})

/**
 * A workflow in ComfyUI's API format: node id to `{ class_type, inputs }`.
 * Kept open on purpose; ComfyUI validates it.
 *
 * @since 0.0.0
 * @category models
 */
export const Workflow = Schema.Record(Schema.String, Schema.Unknown)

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
 * `GET /system_stats`.
 *
 * @since 0.0.0
 * @category rpcs
 */
export const GetSystemStats = Rpc.make("GetSystemStats", {
  success: SystemStats,
  error: ComfyRequestError
})
  .annotate(OpenRpc.Description, "Show the ComfyUI server's version, OS and GPU memory.")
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
 * @since 0.0.0
 * @category groups
 */
export class ComfyRpcs extends RpcGroup.make(GetSystemStats, QueuePrompt) {}
