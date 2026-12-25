/**
 * What the page of `comfy app` and its server say to each other. The server
 * reads files, asks ComfyUI and keeps the runs. The page shows them, and knows
 * neither a path nor ComfyUI's address.
 */
import { Schema } from "effect"
import { ComfySchema, PromptState } from "effect-comfy"
import { RunDiff, RunRecord } from "effect-comfy/records"
import { NodeSpec, Template } from "effect-comfy/workflow"

/** A workflow that is open: 16 hexadecimal digits, the same each time for the same file. */
export const DocumentId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/)).pipe(Schema.brand("DocumentId"))
export type DocumentId = typeof DocumentId.Type

/** Which content of a workflow a form was made from. Another one after each change of the file. */
export const Revision = Schema.String.pipe(Schema.brand("Revision"))
export type Revision = typeof Revision.Type

/** Values of inputs, by the address of each (`12.steps`, `12:5.text`). */
export const Values = Schema.Record(Schema.String, Schema.Json)
export type Values = typeof Values.Type

/**
 * What is wrong with a workflow or a value, in a sentence. `address` names the
 * input it is about, and `choices` what ComfyUI would take there, the closest first.
 */
export const Trouble = Schema.Struct({
  message: Schema.String,
  address: Schema.optional(Schema.String),
  nodeId: Schema.optional(Schema.String),
  choices: Schema.optional(Schema.Array(NodeSpec.Choice))
})
export type Trouble = typeof Trouble.Type

/**
 * The inputs of a workflow that can be set.
 *
 * - `parameters`: in the order of the workflow's nodes.
 * - `problems`: what ComfyUI would refuse the workflow for as it is. A value for
 *   the input it names can put it right.
 * - `touched`: the addresses that runs kept here have changed, the most often
 *   changed first.
 */
export const Form = Schema.Struct({
  revision: Revision,
  description: Schema.optional(Schema.String),
  parameters: Schema.Array(Template.Parameter),
  problems: Schema.Array(Trouble),
  touched: Schema.Array(Schema.String)
})
export type Form = typeof Form.Type

/**
 * How a workflow stands.
 *
 * - `Checking`: ComfyUI is being asked about it, since a time in milliseconds
 *   since the epoch. It may have to start first (`starts`).
 * - `Ready`: `form` is of the file as it is now.
 * - `Refused`: no form can be made of it, for these reasons.
 * - `Unreadable`: the file is gone, or holds no workflow.
 * - `Unanswered`: ComfyUI was not asked, since it is stopped, or did not answer.
 */
export const DocumentState = Schema.TaggedUnion({
  Checking: { since: Schema.Finite, starts: Schema.Boolean },
  Ready: {},
  Refused: { problems: Schema.Array(Trouble) },
  Unreadable: { message: Schema.String },
  Unanswered: { message: Schema.String }
})
export type DocumentState = typeof DocumentState.Type

/** Where a workflow is from: a file, ComfyUI's own list, or dropped on the page. */
export const DocumentKind = Schema.Literals(["file", "saved", "dropped"])
export type DocumentKind = typeof DocumentKind.Type

export const DocumentName = Schema.Struct({ id: DocumentId, kind: DocumentKind, name: Schema.String })
export type DocumentName = typeof DocumentName.Type

/** An open workflow. `form` is the last good one, also while `state` is another than `Ready`. */
export const Document = Schema.Struct({
  ...DocumentName.fields,
  state: DocumentState,
  form: Schema.optional(Form)
})
export type Document = typeof Document.Type

/** A workflow to open: one of ComfyUI's list, or the text of a file that was dropped on the page. */
export const Opening = Schema.TaggedUnion({
  Saved: { path: ComfySchema.WorkflowPath },
  Dropped: { name: Schema.String, text: Schema.String }
})
export type Opening = typeof Opening.Type

export const Media = Schema.Literals(["image", "video", "audio", "other"])
export type Media = typeof Media.Type

/**
 * A file that a run made, and the copy that is kept of it. `name` is ComfyUI's,
 * to be shown. `saved` is false for a preview, which ComfyUI itself throws away.
 */
export const KeptFile = Schema.Struct({
  index: Schema.Int,
  nodeId: Schema.String,
  name: Schema.String,
  media: Media,
  saved: Schema.Boolean,
  state: Schema.Literals(["copying", "kept", "tooLarge", "failed", "removed"])
})
export type KeptFile = typeof KeptFile.Type

/**
 * How a run of this app ended.
 *
 * - `Stopped`: by this page. `Interrupted`: in ComfyUI, by somebody else.
 * - `Refused`: it was never queued.
 * - `Unanswered`: ComfyUI stopped answering, and the run may be going on. `LookAgain` asks.
 * - `Lost`: ComfyUI does not know the prompt any more.
 */
export const RunEnd = Schema.TaggedUnion({
  Succeeded: {},
  Failed: {
    message: Schema.String,
    nodeId: Schema.optional(Schema.String),
    classType: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    exceptionType: Schema.optional(Schema.String),
    traceback: Schema.optional(Schema.Array(Schema.String)),
    outOfMemory: Schema.Boolean
  },
  Interrupted: {},
  Stopped: {},
  Refused: { problems: Schema.Array(Trouble) },
  Unanswered: { message: Schema.String },
  Lost: {}
})
export type RunEnd = typeof RunEnd.Type

export const RunStatus = Schema.Literals([
  "sending",
  "queued",
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "stopped",
  "refused",
  "unanswered",
  "lost"
])
export type RunStatus = typeof RunStatus.Type

/** What an input is called: its node's title or class, and its own label or name. */
export const Label = Schema.Struct({ node: Schema.String, input: Schema.String })
export type Label = typeof Label.Type

/** A setting that differs between two runs. Without `before` or `after`, that run has no such input. */
export const Change = Schema.Struct({
  address: Schema.String,
  label: Label,
  before: Schema.optional(Schema.Json),
  after: Schema.optional(Schema.Json)
})
export type Change = typeof Change.Type

/**
 * A run as the list shows it.
 *
 * - `by`: whether this app started it, or `comfy run` did, of which only the
 *   record is there.
 * - `number`: which run of its workflow it is, from 1.
 * - `changes`: how its settings differ from those of `base`, the run it was
 *   compared with when it was sent.
 * - `cover`: the index of the file that stands for it.
 */
export const RunSummary = Schema.Struct({
  id: RunRecord.RunId,
  by: Schema.Literals(["app", "terminal"]),
  status: RunStatus,
  startedAt: Schema.Finite,
  ms: Schema.optional(Schema.Finite),
  document: Schema.optional(DocumentId),
  name: Schema.optional(Schema.String),
  number: Schema.optional(Schema.Int),
  base: Schema.optional(RunRecord.RunId),
  changes: Schema.Array(Change),
  models: Schema.Array(Schema.String),
  files: Schema.Int,
  cover: Schema.optional(Schema.Struct({ index: Schema.Int, media: Media }))
})
export type RunSummary = typeof RunSummary.Type

/**
 * One run in full.
 *
 * - `Kept`: started here. `settings` has every value it ran with, and `state`
 *   how far it is, at most ten times a second. `ahead` is how many prompts
 *   ComfyUI runs before it, while it waits.
 * - `Recorded`: started by `comfy run`. Its texts are hidden (`docs/run-records.md`).
 */
export const RunDetail = Schema.TaggedUnion({
  Kept: {
    summary: RunSummary,
    settings: Values,
    labels: Schema.Record(Schema.String, Label),
    files: Schema.Array(KeptFile),
    state: PromptState.PromptState,
    ahead: Schema.optional(Schema.Int),
    end: Schema.optional(RunEnd)
  },
  Recorded: { summary: RunSummary, record: RunRecord.RunRecord }
})
export type RunDetail = typeof RunDetail.Type

/** Two runs beside each other. `texts` is `hidden` when one of them has only its record. */
export const Comparison = Schema.Struct({
  before: RunRecord.RunId,
  after: RunRecord.RunId,
  changes: Schema.Array(Change),
  texts: Schema.Literals(["shown", "hidden"]),
  diff: RunDiff.RunDiff
})
export type Comparison = typeof Comparison.Type

/** The program behind the page. `comfy` says which ComfyUI it uses, in words. */
export const App = Schema.Struct({
  version: Schema.String,
  comfy: Schema.String,
  onDemand: Schema.Boolean,
  documents: Schema.Array(DocumentName)
})
export type App = typeof App.Type
