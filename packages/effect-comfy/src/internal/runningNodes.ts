/**
 * Which nodes of a prompt are running, from its events: `PromptState` times
 * them and `ComfyTrace` gives them spans. ComfyUI runs nodes that wait on
 * something else, as API nodes do, at the same time, so one that starts does
 * not mean that the one before has ended.
 */
import { Array, Option, Record } from "effect"
import { type NodeProgress, RunEvent } from "../ComfySchema.ts"

type Reported = Record.ReadonlyRecord<string, NodeProgress>

/**
 * The id in the workflow of a node ComfyUI names. A loop's copy of a node, and
 * a node another expanded into, have ids of their own, and ComfyUI says which
 * node of the workflow shows them. (Its `real_node_id` is not that one: for a
 * loop's copies it is the node that starts the loop.)
 */
export const shownAs = (nodes: Reported, id: string): string =>
  Option.match(Record.get(nodes, id), { onNone: () => id, onSome: ({ displayNodeId }) => displayNodeId ?? id })

/**
 * The nodes running after an event, by their ids in the workflow. A
 * `ProgressState` lists every node that has started, so one it leaves out has
 * gone back to waiting for an input. Until the first one, all that is known is
 * the node ComfyUI named last.
 */
export const runningNodes = (
  event: RunEvent,
  known: {
    /** The nodes that ran before the event. */
    readonly running: ReadonlyArray<string>
    /** The node ComfyUI named last, in this event or before. */
    readonly current: string | undefined
    /** The last state it reported of each node, in this event or before. */
    readonly nodes: Reported
  }
): ReadonlyArray<string> => {
  if (RunEvent.guards.Succeeded(event)) {
    return []
  }
  if (RunEvent.guards.ProgressState(event)) {
    const running = Record.filter(event.nodes, (node) => node.state === "running")
    return Array.dedupe(Array.map(Record.keys(running), (id) => shownAs(event.nodes, id)))
  }
  return Record.isEmptyReadonlyRecord(known.nodes) ? Array.fromNullishOr(known.current) : known.running
}
