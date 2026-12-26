/** The class types that make the fake ComfyUI do something with a prompt. */
import { Array, HashSet, Option, Record, Result, Schema } from "effect"
import { decodeObject } from "./nodes.ts"

/** The class types that change what a prompt does, listed in the module doc. */
export const Scenario = Schema.Literals([
  "Fails",
  "Interrupted",
  "Waits",
  "Busy",
  "BadNode",
  "DropsRequest",
  "DropsReply"
])

export type Scenario = typeof Scenario.Type

const decodeScenarioNode = Schema.decodeUnknownResult(Schema.Struct({ class_type: Scenario }))

/**
 * Whether a prompt picked a scenario. `HashSet.has` alone would take a
 * misspelt name, since a set of scenarios is also a set of strings.
 */
export const picks = (picked: HashSet.HashSet<Scenario>, scenario: Scenario): boolean => HashSet.has(picked, scenario)

/**
 * The scenarios a prompt's nodes pick. Nodes of other class types, and nodes
 * without one, pick none; the fake checks nothing else about a prompt.
 */
export const scenarios = (prompt: unknown): HashSet.HashSet<Scenario> =>
  HashSet.fromIterable(
    Array.filterMap(
      Option.match(decodeObject(prompt), { onNone: () => [], onSome: (nodes) => Record.values(nodes) }),
      (node) => Result.map(decodeScenarioNode(node), (decoded) => decoded.class_type)
    )
  )
