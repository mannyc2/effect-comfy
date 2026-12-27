/** The class types that make the fake ComfyUI do something with a prompt. */
import { Array, Option, Record } from "effect"
import type { ApiWorkflow } from "../../workflow/ApiWorkflow.ts"

/** The class types that change what a prompt does, listed in the module doc of `FakeComfy`. */
export type Scenario = "Fails" | "Interrupted" | "Waits" | "Busy" | "BadNode" | "DropsRequest" | "DropsReply"

/** The first node of a prompt that picks a scenario. The fake checks nothing else about the prompt. */
export const scenarioNode = (prompt: ApiWorkflow, scenario: Scenario): Option.Option<string> =>
  Option.map(
    Array.findFirst(Record.toEntries(prompt), ([, node]) => node.class_type === scenario),
    ([id]) => id
  )

export const picks = (prompt: ApiWorkflow, scenario: Scenario): boolean => Option.isSome(scenarioNode(prompt, scenario))
