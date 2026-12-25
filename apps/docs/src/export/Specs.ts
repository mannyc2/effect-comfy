/** What the site knows of ComfyUI's node classes. A saved workflow has values without names, and the classes name them. */
import { Context, type Effect } from "effect"
import type { NodeSpec } from "effect-comfy/workflow"

export type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

export class NodeSpecs extends Context.Service<
  NodeSpecs,
  {
    /** Those of these classes that are known. A node of any other class is drawn from what its workflow says of it. */
    readonly specsFor: (classTypes: ReadonlyArray<string>) => Effect.Effect<Specs>
  }
>()("docs/export/NodeSpecs") {}
