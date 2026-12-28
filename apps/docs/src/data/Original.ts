/** What it takes to open a workflow again with other values in it. A page asks for it when someone changes the first one. */
import { Schema } from "effect"
import { ApiWorkflow, EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { Placements } from "./Placements.ts"

/** A picture that a node shows, at an address, by the id that ComfyUI has for the node. */
export const Shown = Schema.Struct({
  node: Schema.String,
  href: Schema.String,
  width: Schema.Finite,
  height: Schema.Finite
})
export type Shown = typeof Shown.Type

export const Original = Schema.Struct({
  /** As ComfyUI's editor saves it. */
  editor: EditorWorkflow.EditorWorkflow,
  /** As ComfyUI runs it. */
  workflow: ApiWorkflow.ApiWorkflow,
  /** What ComfyUI says of the node classes in it. */
  definitions: NodeSpec.ObjectInfo,
  placements: Placements,
  shown: Schema.Array(Shown)
})
export type Original = typeof Original.Type
