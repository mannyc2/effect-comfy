/** What a page hears of a run, and what it asks for. */
import { Schema } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import { Moment, Recording } from "./Recording.ts"

/**
 * Whose picture a run gives: the one that the workflow came with, one by the
 * page's painter, one that it painted by chance since it knew no word of the
 * prompt, or a model's.
 */
export const By = Schema.Literals(["recipe", "painter", "chance", "model"])

/** Seconds since the run began, if a real ComfyUI does it. A page that plays one knows them before. */
const At = { at: Schema.optionalKey(Schema.Finite) }

/** The library's `RunEvent`s that a page has a use for. A picture comes as an address that the page can show. */
export const Heard = Schema.TaggedUnion({
  Queued: { by: By },
  Cached: { nodes: Schema.Array(Schema.String) },
  Executing: { nodeId: Schema.String, ...At },
  Progress: { nodeId: Schema.String, value: Schema.Finite, max: Schema.Finite, ...At },
  Preview: { href: Schema.String },
  /** The file that a node saved, and the address of what can be seen of it. */
  Executed: {
    nodeId: Schema.String,
    href: Schema.optional(Schema.String),
    file: Schema.optional(Schema.Struct({ name: Schema.String, href: Schema.String }))
  },
  Succeeded: At
})
export type Heard = typeof Heard.Type

/** The library's `RunFailed`, or what kept the run from starting. */
export class RunBroke extends Schema.TaggedError<RunBroke, { readonly brand: unique symbol }>()("RunBroke", {
  /** The node that raised, if one did. */
  nodeId: Schema.optional(Schema.String),
  type: Schema.String,
  message: Schema.String,
  /** ComfyUI stopped answering, and may go on with it. */
  isLost: Schema.optional(Schema.Boolean)
}) {}

/** What the page's own painter is to paint. */
export const Subject = Schema.Struct({
  prompt: Schema.String,
  seed: Schema.Finite,
  width: Schema.Int,
  height: Schema.Int,
  steps: Schema.Int,
  cfg: Schema.Finite
})
export type Subject = typeof Subject.Type

/** A workflow to run, and where, or how the page is to play it. */
export const Plan = Schema.Struct({
  workflow: ApiWorkflow.ApiWorkflow,
  /** The address of the ComfyUI that runs it. Without one, the page's stand-in for it plays the rest of this. */
  at: Schema.NullOr(Schema.String),
  /** Which nodes run, and how long each takes. */
  recording: Recording,
  /** Where in that it goes on. What is before it takes no time. A real ComfyUI starts at the start. */
  from: Moment,
  /** How many times as fast as that it plays. */
  rate: Schema.Finite,
  /** The node that the picture comes out of. */
  result: Schema.NullOr(Schema.String),
  /** The picture that comes out, unless there is something to paint. */
  picture: Schema.NullOr(Schema.String),
  paint: Schema.NullOr(Subject),
  /** The node that runs out of memory, if one does. */
  fails: Schema.NullOr(Schema.Struct({ node: Schema.String, message: Schema.String }))
})
export type Plan = typeof Plan.Type
