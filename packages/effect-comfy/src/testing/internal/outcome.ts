/** What the fake ComfyUI does with a prompt. */
import { Schema } from "effect"
import * as ComfySchema from "../../ComfySchema.ts"

/**
 * A file in one of ComfyUI's folders, and its bytes: one a client uploaded
 * (`Fake.uploads`), or one a prompt writes as it runs (`Outcome`).
 *
 * @since 0.0.4
 * @category models
 */
export const StoredFile = Schema.Struct({ file: ComfySchema.ImageRef, bytes: Schema.Uint8Array })

/**
 * @since 0.0.4
 * @category models
 */
export type StoredFile = typeof StoredFile.Type

/**
 * One update of a node's progress bar: `value` of `max`, and the live preview
 * ComfyUI sends with it, if any, once it has worked on that step for `takes`.
 */
export const Step = Schema.Struct({
  value: Schema.Finite,
  max: Schema.Finite,
  takes: Schema.optional(Schema.Duration),
  preview: Schema.optional(Schema.Struct({ format: Schema.Literals(["jpeg", "png"]), image: Schema.Uint8Array }))
})

// What a prompt that runs shows, however it ends.
const runFields = {
  outputs: Schema.optional(ComfySchema.Outputs),
  progress: Schema.optional(Schema.Record(Schema.String, Schema.Array(Step))),
  takes: Schema.optional(Schema.Record(Schema.String, Schema.Duration)),
  cached: Schema.optional(Schema.Array(Schema.String)),
  files: Schema.optional(Schema.Array(StoredFile))
}

/**
 * What the fake does with a prompt, as `Options.onPrompt` decides when
 * `POST /prompt` sends it:
 *
 * - `Succeed`: the prompt runs, and every node finishes.
 * - `Fail`: the prompt runs until node `nodeId`, which raises: ComfyUI's
 *   `execution_error`, with `exceptionType` (such as
 *   `torch.OutOfMemoryError`), `message` and `traceback`, and the class type
 *   the workflow gives the node.
 * - `Interrupt`: the prompt runs until node `nodeId`, where it is interrupted
 *   (`execution_interrupted`).
 * - `Reject`: `POST /prompt` refuses the workflow with a 400 and ComfyUI's
 *   validation report: `{ error: { type, message, details, extra_info },
 *   node_errors }`, from `errorType`, `message`, `details` (`""` when left
 *   out), `extraInfo` (`{}`) and `nodeErrors` (`{}`), which go on the wire as
 *   they are. Nothing is queued.
 * - `Default`: what the class types in the workflow say (the module doc).
 *
 * A prompt that runs runs the nodes ComfyUI would, each once and after those
 * its inputs link to: its output nodes (those the request names, when it
 * names some, but none whose loader lacks its file) and what they read from,
 * or every node when it has no output node. A node the outcome names runs
 * too, whether the workflow has it or not. Those that `cached` names, which
 * ComfyUI keeps from an earlier prompt, do not run, save the one the prompt
 * stops at. The client hears their ids at the start, and then that each output
 * node among them, or one with `outputs`, is finished, with its `outputs` or
 * `null`. While a node runs, its `progress` steps play (each with its preview,
 * if any); when it finishes, the client hears its `outputs`, if any. It all
 * happens at once, unless `takes` says how long a node works before its first
 * step, or a step's own `takes` how long that step does. An interrupt does not
 * cut that short: the node stops when the time is over, before the client hears
 * of the step. The times that ComfyUI's messages and history give are one fixed
 * moment, whatever `takes` says. The history keeps the outputs of the nodes that
 * finished. As the prompt starts, the fake writes `files`; as a
 * node finishes, `imageBytes` for each file its outputs name that the fake
 * holds no file for, so `GET /view` serves every one.
 *
 * @since 0.0.4
 * @category models
 */
export const Outcome = Schema.TaggedUnion({
  Succeed: runFields,
  Fail: {
    ...runFields,
    nodeId: Schema.String,
    exceptionType: Schema.String,
    message: Schema.String,
    traceback: Schema.optional(Schema.Array(Schema.String))
  },
  Interrupt: { ...runFields, nodeId: Schema.String },
  Reject: {
    errorType: Schema.String,
    message: Schema.String,
    details: Schema.optional(Schema.String),
    extraInfo: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    nodeErrors: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
  },
  Default: {}
})

/**
 * @since 0.0.4
 * @category models
 */
export type Outcome = typeof Outcome.Type

/** The outcomes that run the prompt, which a queued prompt keeps. */
export type Played = Exclude<Outcome, { readonly _tag: "Reject" | "Default" }>
