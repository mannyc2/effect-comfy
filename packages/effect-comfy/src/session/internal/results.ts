/** What a step is asked for, and what the program gets of it. */
import { Array, Option, Predicate, Record, Result } from "effect"
import type { NodeOutput, PromptId } from "../../ComfySchema.ts"
import { type Call, type Called, CallTypeId, type Output, type Outputs, OutputTypeId } from "../../graph/Graph.ts"
import { byNameAndPosition } from "../../internal/nodeOutputs.ts"
import { UnexpectedValue } from "../SessionError.ts"
import { slotName, Source, type Target, valueName } from "./assemble.ts"
import { isHeld, type Ledger } from "./held.ts"
import { isPlain, readPlain } from "./plain.ts"
import type { Collected } from "./wire.ts"

/** What a step runs its nodes for: what they give, or what they report. */
export type Purpose = "hold" | "report"

/** Whether a program gets numbers and texts as they are, or a reference to them too. */
export type Mode = "held" | "plain"

/** Something a step is asked for, and the node it is from. */
export interface Asked {
  readonly origin: Call | string
  readonly target: Target
  /** The one output asked for, or none for a node. */
  readonly only: Option.Option<number>
}

/** A step that ran. */
export interface Done {
  readonly promptId: PromptId
  readonly purpose: Purpose
  readonly asked: ReadonlyArray<Asked>
  readonly collected: Collected
  /** What each node asked for reported. */
  readonly reports: ReadonlyArray<NodeOutput>
}

export const isCalled = (value: unknown): value is Called => Predicate.hasProperty(value, CallTypeId)

// None for a node that `unchecked` made, whose class says nothing.
const outputsOfCall = (call: Call | string): Outputs => (Predicate.isString(call) ? [] : (call.outputs ?? []))
const slotsOf = (call: Call): ReadonlyArray<number> => Array.map(outputsOfCall(call), (_, slot) => slot)

/** The node that `asked` runs, or none for a value that is held. */
const callOf = (asked: Called | Output): ReadonlyArray<Call> => {
  if (isCalled(asked)) {
    return [asked[CallTypeId]]
  }
  const { node } = asked[OutputTypeId]
  return isHeld(asked) || Predicate.isString(node) ? [] : [node]
}

/** What a step for `nodes` is asked for, and where it finds each output that its nodes read. */
export const askedOf = (ledger: Ledger, nodes: ReadonlyArray<Called | Output>, purpose: Purpose) => {
  const sourceOf = ledger.sourceIn(new Set(Array.flatMap(nodes, (node) => callOf(node))))
  const asked = Array.map(nodes, (node): Asked => {
    if (isCalled(node)) {
      const call = node[CallTypeId]
      // One output is held to report a node that has any, since ComfyUI runs a
      // node only to save something or for another node to read.
      const slots = purpose === "hold" ? slotsOf(call) : Array.take(slotsOf(call), 1)
      return { origin: call, target: { source: Source.Run({ call }), slots }, only: Option.none() }
    }
    const { node: origin, slot } = node[OutputTypeId]
    return { origin, target: { source: sourceOf(node), slots: [slot] }, only: Option.some(slot) }
  })
  return { asked, sourceOf }
}

/** What the program gets for each thing that a step was asked for, in order. */
export const resultsOf = (
  ledger: Ledger,
  mode: Mode,
  { asked, collected, promptId }: Done
): Result.Result<ReadonlyArray<unknown>, UnexpectedValue> => {
  const valueAt = (origin: Call | string, index: number, slot: number): Result.Result<unknown, UnexpectedValue> =>
    Option.match(
      Option.filter(Array.get(outputsOfCall(origin), slot), ([, type]) => mode === "plain" && isPlain(type)),
      {
        onNone: () => Result.succeed(ledger.reference(origin, slot, valueName(promptId, index, slot))),
        onSome: ([output, type]) =>
          Result.mapError(
            readPlain(type, Record.get(collected.values, slotName(index, slot))),
            (found) => new UnexpectedValue({ promptId, output, expected: type, found })
          )
      }
    )
  return Result.all(
    Array.map(asked, ({ only, origin }, index) => {
      const outputs = outputsOfCall(origin)
      return Option.match(outputs.length === 1 ? Option.some(0) : only, {
        onSome: (slot) => valueAt(origin, index, slot),
        onNone: () =>
          Result.map(Result.all(Array.map(outputs, (_, slot) => valueAt(origin, index, slot))), (values) =>
            byNameAndPosition(outputs, (slot) => Option.getOrUndefined(Array.get(values, slot)))
          )
      })
    })
  )
}
