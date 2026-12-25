/**
 * Telling ComfyUI's two workflow formats apart, and the descriptions of the
 * problems that both a template and a conversion between the formats report.
 */
import { Array, Schema } from "effect"

/** Whether a workflow is in the editor's format rather than the API format. */
export const isEditorFormat: (workflow: unknown) => boolean = Schema.is(
  Schema.Struct({ nodes: Schema.Array(Schema.Unknown) })
)

/**
 * The one description both converters give a node whose class the server does
 * not have. That can be one of an installed custom node, which ComfyUI could not
 * load, or whose definition fails.
 */
export const unknownNodeClass = (node: string, classType: string): string =>
  `Node ${node} is a ${classType}, which this server does not have. Install the custom node that provides it, or remove node ${node}. If it is installed, ComfyUI's log says why it does not work.`

/** An API-format input that holds a list that is no link. */
export const malformedLink = (node: string, input: string): string =>
  `Node ${node}'s ${input} holds a list that is not a link, and ComfyUI reads every list as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0].`

/** An API-format input linked to a node the workflow does not have. */
export const missingSource = (node: string, input: string, source: string): string =>
  `Node ${node}'s ${input} is linked to node ${source}, which this workflow does not have. Link it to a node that is there.`

/** An API-format input linked to output `slot` of a class that has `outputs` outputs. */
export const missingOutput = (link: {
  readonly nodeId: string
  readonly input: string
  readonly source: string
  readonly sourceClass: string
  readonly slot: number
  readonly outputs: number
}): string =>
  `Node ${link.nodeId}'s ${link.input} is linked to output ${link.slot} of node ${link.source} (${link.sourceClass}), which ${
    link.outputs === 0
      ? "has no outputs"
      : link.outputs === 1
        ? "has only output 0"
        : `has outputs 0 to ${link.outputs - 1}`
  }. Link it to an output that is there.`

/** API-format nodes that feed each other in a loop. */
export const loop = (nodes: Array.NonEmptyReadonlyArray<string>): string =>
  `${nodes.length === 1 ? `Node ${nodes[0]} feeds itself` : `Nodes ${Array.join(nodes, ", ")} feed each other`} in a loop, which ComfyUI cannot run. Remove one of the links.`
