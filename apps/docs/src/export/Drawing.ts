/** What the page asks of the worker that draws. A large workflow takes a second or two, in which the page has to go on. */
import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"
import { Scene } from "effect-diagram"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { Settings } from "./Settings.ts"

/** There is no picture, and why. */
export class CannotDraw extends Schema.TaggedError<CannotDraw, { readonly brand: unique symbol }>()("CannotDraw", {
  reason: Schema.String
}) {
  override get message(): string {
    return this.reason
  }
}

/** A picture that a node shows, such as the one that the workflow made. */
export const Shown = Schema.Struct({
  /** The id that ComfyUI has for the node. */
  node: Schema.String,
  /** The file: a PNG, JPEG, GIF, WebP or AVIF. */
  bytes: Schema.Uint8Array
})
export type Shown = typeof Shown.Type

/** What a workflow has that there is something to set for. */
export const About = Schema.Struct({
  /** Its groups that have a title. Several can have the same, or that of a node, and then the title isn't its own. */
  groups: Schema.Array(Schema.Struct({ index: Schema.Finite, title: Schema.String, hasOwnTitle: Schema.Boolean })),
  subgraphs: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
  /** The nodes that what it makes ends in, which can show a picture of that. */
  ends: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String }))
})
export type About = typeof About.Type

const Specs = Schema.Record(Schema.String, NodeSpec.NodeSpec)

export const Subject = Schema.Struct({
  /** The workflow's file, as ComfyUI's editor saves it. */
  editor: Schema.Unknown,
  specs: Specs,
  shown: Schema.Array(Shown),
  settings: Settings
})
export type Subject = typeof Subject.Type

export const Drawn = Schema.Struct({
  scene: Scene.Schema,
  /** The classes that no spec was known for, so that their values have no names. */
  guessed: Schema.Array(Schema.String),
  /** What it shows has notes and more, so that there is a picture without them too. */
  hasNotes: Schema.Boolean,
  /** The nodes whose file is no picture, and that are drawn without. */
  unread: Schema.Array(Schema.String),
  /** The nodes that aren't in the part that is drawn, so that what they show is at most behind it. */
  absent: Schema.Array(Schema.String)
})
export type Drawn = typeof Drawn.Type

/**
 * A picture as a file, and the workflow that it is of. When it shows a part, that is all this has: someone who
 * shares a part does not expect to give the rest away.
 */
export const Written = Schema.Struct({
  svg: Schema.String,
  workflow: EditorWorkflow.EditorWorkflow
})
export type Written = typeof Written.Type

export const Drawing = RpcGroup.make(
  /** The classes of a workflow's nodes, whose specs the rest takes. */
  Rpc.make("Classes", {
    payload: { editor: Schema.Unknown },
    success: Schema.Array(Schema.String),
    error: CannotDraw
  }),
  Rpc.make("Read", { payload: { editor: Schema.Unknown, specs: Specs }, success: About, error: CannotDraw }),
  Rpc.make("Draw", { payload: Subject, success: Drawn, error: CannotDraw }),
  Rpc.make("Write", {
    payload: { ...Subject.fields, holdsWorkflow: Schema.Boolean },
    success: Written,
    error: CannotDraw
  })
)
