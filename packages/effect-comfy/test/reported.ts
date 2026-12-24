/** ComfyUI's reports of which nodes run, for the tests of what reads them. */
import { Predicate, Record, String } from "effect"
import { ComfySchema } from "../src/index.ts"

export const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")

/**
 * A `progress_state` message: the state of each node that has started, by id,
 * and the workflow's node that shows it when it is another.
 */
export const reported = (
  nodes: Record.ReadonlyRecord<
    string,
    ComfySchema.NodeExecutionState | readonly [ComfySchema.NodeExecutionState, string]
  >
): ComfySchema.RunEvent =>
  ComfySchema.RunEvent.cases.ProgressState.make({
    promptId,
    nodes: Record.map(nodes, (told, nodeId) => {
      const [state, displayNodeId] = Predicate.isString(told) ? [told, nodeId] : told
      return { nodeId, displayNodeId, realNodeId: String.replace(nodeId, /\..*$/, ""), state, value: 0, max: 1 }
    })
  })

/** The id of the copy a loop started by "8" makes of "3" for one turn. */
export const turn = (n: number) => `8.0.0.${n}_3`
