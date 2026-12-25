/** The node classes of one workflow, that came with it. The site has all of ComfyUI's, but those are 2 MB to load. */
import { Effect, Layer } from "effect"
import { NodeSpec } from "effect-comfy/workflow"
import { NodeSpecs } from "../export/Specs.ts"

export const knowing = (definitions: NodeSpec.ObjectInfo) =>
  Layer.sync(NodeSpecs, () => {
    const specs = NodeSpec.fromObjectInfo(definitions)
    return NodeSpecs.of({ specsFor: () => Effect.succeed(specs) })
  })
