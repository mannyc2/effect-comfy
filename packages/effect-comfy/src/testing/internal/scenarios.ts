/** The class types that make the fake ComfyUI do something with a prompt. */
import { Array, Option, Record } from "effect"
import { classTypeOf, workflowOf } from "./nodes.ts"

/** The class types that change what a prompt does, listed in the module doc of `FakeComfy`. */
export type Scenario = "Fails" | "Interrupted" | "Waits" | "Busy" | "BadNode" | "DropsRequest" | "DropsReply"

/** The first node of a prompt that picks a scenario. The fake checks nothing else about the prompt. */
export const scenarioNode = (prompt: unknown, scenario: Scenario): Option.Option<string> => {
  const workflow = workflowOf(prompt)
  return Array.findFirst(Record.keys(workflow), (node) => classTypeOf(workflow, node) === scenario)
}

export const picks = (prompt: unknown, scenario: Scenario): boolean => Option.isSome(scenarioNode(prompt, scenario))
