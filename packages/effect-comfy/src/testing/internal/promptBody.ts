/** The body of `POST /prompt`, and what ComfyUI keeps of it. */
import { Array, Option, Record, Schema } from "effect"
import { HttpServerResponse } from "effect/http"
import * as ComfySchema from "../../ComfySchema.ts"
import * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"
import * as Python from "./python.ts"
import { decodeObject } from "./nodes.ts"

/**
 * ComfyUI reads `number`, `front`, `prompt` and `prompt_id` itself, as Python
 * values, so the fake does too.
 */
export const PromptBody = Schema.Struct({
  number: Schema.optional(Schema.Unknown),
  front: Schema.optional(Schema.Unknown),
  prompt: Schema.optional(Schema.Unknown),
  prompt_id: Schema.optional(Schema.Unknown),
  client_id: Schema.optional(Schema.String),
  workflow_metadata: Schema.optional(Schema.Unknown),
  extra_data: Schema.optional(Schema.Unknown),
  partial_execution_targets: Schema.optional(Schema.Array(Schema.String))
})

export const decodeWorkflow = Schema.decodeUnknownOption(ApiWorkflow.ApiWorkflow)

/** The library's prompt id is the one ComfyUI's `validate_job_id` takes. */
export const isJobId = Schema.is(ComfySchema.NewPromptId)

/** How `post_prompt` refuses a body before it validates the prompt. */
export const refused = (type: string, message: string, details: string) =>
  HttpServerResponse.jsonUnsafe({ error: { type, message, details, extra_info: {} }, node_errors: {} }, { status: 400 })

const decodeWorkflowId = Schema.decodeUnknownOption(
  Schema.Struct({
    extra_pnginfo: Schema.Struct({ workflow: Schema.Struct({ id: Schema.NonEmptyString }) })
  })
)

// ComfyUI keeps workflow metadata that `json.dumps` writes in at most 256
// characters, which counts its spaces and its escapes of anything outside ASCII.
const fitsMetadata = (metadata: Readonly<Record<string, unknown>>) => Python.jsonDumps(metadata).length <= 256

/**
 * As ComfyUI's `server.py` does: the body's `workflow_metadata`, when it is
 * an object that fits, or else the id of the editor workflow the prompt
 * carries, when that fits, or none.
 */
export const workflowMetadata = (body: typeof PromptBody.Type): Option.Option<Readonly<Record<string, unknown>>> =>
  Option.orElse(
    Option.filter(decodeObject(body.workflow_metadata), (metadata) => fitsMetadata(metadata)),
    () =>
      Option.filter(
        Option.map(decodeWorkflowId(body.extra_data), (extra) => ({ workflow_id: extra.extra_pnginfo.workflow.id })),
        (metadata) => fitsMetadata(metadata)
      )
  )

// The keys ComfyUI takes out of `extra_data` and keeps apart, so that no
// queue, history or job lists them: `execution.SENSITIVE_EXTRA_DATA_KEYS`.
const sensitiveKeys = ["auth_token_comfy_org", "api_key_comfy_org"]

/**
 * The `extra_data` ComfyUI's `POST /prompt` keeps with a prompt, which `/queue`,
 * `/history` and `/api/jobs/{id}` all give back: the body's, without its own
 * `workflow_metadata` or a sensitive key, then the client id, the workflow
 * metadata, the `Comfy-Usage-Source` header unless the body had one, and the
 * time it was queued. As in a Python dict, a key set again keeps its place.
 */
export const promptExtraData = (
  body: typeof PromptBody.Type,
  usageSource: Option.Option<string>,
  createTime: number
): Readonly<Record<string, unknown>> => {
  const sent = Record.filter(
    Option.getOrElse(decodeObject(body.extra_data), () => ({})),
    (_, key) => key !== "workflow_metadata" && !Array.contains(sensitiveKeys, key)
  )
  return {
    ...sent,
    ...(body.client_id === undefined ? {} : { client_id: body.client_id }),
    ...Option.match(workflowMetadata(body), {
      onNone: () => ({}),
      onSome: (metadata) => ({ workflow_metadata: metadata })
    }),
    ...(Record.has(sent, "comfy_usage_source")
      ? {}
      : Option.match(usageSource, { onNone: () => ({}), onSome: (source) => ({ comfy_usage_source: source }) })),
    create_time: createTime
  }
}
