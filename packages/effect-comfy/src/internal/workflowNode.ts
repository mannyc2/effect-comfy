/**
 * A node of the workflow a run executes, as `PromptState` and `ComfyTrace`
 * name the node an event is about: its class, and its title when it has one.
 */
import { Option, Record, Schema } from "effect"
import { ApiNode, type ApiWorkflow } from "../workflow/ApiWorkflow.ts"

const decodeNode = Schema.decodeUnknownOption(ApiNode)

/**
 * Node `id` of `workflow`. An API workflow is read as a JSON object and no
 * more, so an entry that is not a node (no `class_type`) gives none, as an id
 * the workflow lacks does: a node ComfyUI expanded at run time, say.
 */
export const nodeOf = (workflow: ApiWorkflow, id: string): Option.Option<ApiNode> =>
  Option.flatMap(Record.get(workflow, id), (value) => decodeNode(value))
