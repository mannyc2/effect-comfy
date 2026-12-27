/** The body of `POST /prompt`, and what ComfyUI keeps of it. */
import { Array, Effect, Option, Record, Schema } from "effect"
import * as ComfySchema from "../../ComfySchema.ts"
import * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"
import { json, serverError } from "./answers.ts"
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

// ComfyUI reads a node's title only to name it in an error, and its inputs only
// once an output needs them. It refuses an output that needs a node without
// `inputs`, and the fake queues it: no client of this library sends one.
const { _meta: titled } = ApiWorkflow.ApiNode.schema.fields
const Node = Schema.StructWithRest(
  Schema.Struct({
    class_type: Schema.String,
    inputs: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    _meta: titled.pipe(Schema.catchDecoding(() => Effect.succeedNone))
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)

/** The nodes of a prompt that ComfyUI does not refuse for one of them being none. */
export const decodeNodes = Schema.decodeUnknownOption(Schema.Record(Schema.String, Node))

/** The library's prompt id is the one ComfyUI's `validate_job_id` takes. */
export const isJobId = Schema.is(ComfySchema.NewPromptId)

/** How `post_prompt` refuses a prompt. */
export const refused = (type: string, message: string, details: string, extraInfo = {}, nodeErrors = {}) =>
  json({ error: { type, message, details, extra_info: extraInfo }, node_errors: nodeErrors }, 400)

const decodeTitled = Schema.decodeUnknownOption(
  Schema.Struct({
    class_type: Schema.optional(Schema.Unknown),
    _meta: Schema.optional(Schema.Struct({ title: Schema.optional(Schema.Unknown) }))
  })
)

const hasClass = Schema.is(Schema.Struct({ class_type: Schema.String }))

/**
 * How ComfyUI answers a prompt with an entry that is no node: it refuses the
 * first without a class it could know, and raises when that is no object, or
 * when a node's inputs are none.
 */
export const notNodes = (prompt: unknown) =>
  Option.getOrElse(
    Option.gen(function* () {
      const entries = Record.toEntries(yield* decodeObject(prompt))
      const [id, entry] = yield* Array.findFirst(entries, ([, each]) => !hasClass(each))
      const { _meta: { title } = {}, class_type: classType } = yield* decodeTitled(entry)
      const named = title ?? classType ?? null
      return refused(
        "missing_node_type",
        classType === undefined
          ? `Node '${Python.truthy(named) ? Python.str(named) : `ID #${id}`}' has no class_type. The workflow may be corrupted or a custom node is missing.`
          : `Node '${Python.str(named)}' not found. The custom node may not be installed.`,
        `Node ID '#${id}'`,
        { node_id: id, class_type: classType ?? null, node_title: named }
      )
    }),
    () => serverError
  )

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
