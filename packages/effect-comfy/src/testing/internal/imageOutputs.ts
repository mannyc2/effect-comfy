/** Which output nodes give an image as they run. */
import { Array, Option, Schema } from "effect"
import * as NodeSpec from "../../workflow/NodeSpec.ts"

/** Whether a node of this class gives an image: an output node that takes one, as `SaveImage` and `PreviewImage` do. */
export const givesImage = (spec: NodeSpec.NodeSpec): boolean =>
  spec.outputNode &&
  Array.some(
    spec.inputs,
    (slot) => NodeSpec.InputSpec.guards.Link(slot.spec) && Array.contains(slot.spec.types, "IMAGE")
  )

const decodeDefinition = Schema.decodeUnknownOption(NodeSpec.NodeDefinition)

/** `givesImage`, of a class as `GET /object_info` sends it. */
export const definitionGivesImage = (classType: string, definition: unknown): boolean =>
  Option.exists(decodeDefinition(definition), (decoded) => givesImage(NodeSpec.fromDefinition(classType, decoded)))
