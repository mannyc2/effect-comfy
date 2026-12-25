/**
 * A workflow as it runs. ComfyUI's templates keep a value in a node of its own,
 * and a switch beside it for a faster way that is off. Two such workflows
 * differ in a dozen nodes where they do the same, or say `steps` of both
 * where one makes 50 and the other 2. So each input gets what it comes to, and
 * what no longer leads anywhere is left out.
 */
import { Array, Option, Predicate, Record } from "effect"
import { ApiWorkflow } from "effect-comfy/workflow"
import { linkOf, valueOf } from "../../estimate/settings.ts"

export interface Settled {
  readonly workflow: ApiWorkflow.Nodes
  /** The nodes behind a switch that is off, by their ids. */
  readonly off: ReadonlyArray<string>
}

/** The nodes that another one takes something from. */
const givingIn = (workflow: ApiWorkflow.Nodes): ReadonlySet<string> =>
  new Set(
    Array.flatMap(Record.values(workflow), ({ inputs }) =>
      Array.getSomes(
        Array.map(Record.values(inputs), (value) =>
          Option.map(ApiWorkflow.followLink(workflow, value), ({ id }) => id)
        )
      )
    )
  )

/** Without the nodes that gave something before, and now don't. */
const leading = (workflow: ApiWorkflow.Nodes, gave: ReadonlySet<string>): ApiWorkflow.Nodes => {
  const gives = givingIn(workflow)
  const left = Record.filter(workflow, (_, id) => gives.has(id) || !gave.has(id))
  return Record.size(left) === Record.size(workflow) ? workflow : leading(left, gave)
}

/** They only hand a value on, so nobody misses them. */
const isHolder = (classType: string): boolean =>
  /^Primitive/.test(classType) || classType === "ComfySwitchNode" || classType === "ResolutionSelector"

export const settled = (workflow: ApiWorkflow.Nodes): Settled => {
  const direct = Record.map(workflow, (node, id) => ({
    ...node,
    inputs: Record.map(node.inputs, (value, key) =>
      Option.match(ApiWorkflow.followLink(workflow, value), {
        onNone: () => value,
        onSome: () =>
          Option.getOrElse(
            Option.orElse(
              Option.filter(valueOf(workflow, id, key), (each) => !Predicate.isUndefined(each)),
              () => Option.map(linkOf(workflow, id, key), ({ nodeId, slot }): unknown => [nodeId, slot])
            ),
            () => value
          )
      })
    )
  }))
  const kept = leading(direct, givingIn(workflow))
  return {
    workflow: kept,
    off: Array.filter(
      Record.keys(workflow),
      (id) => !Record.has(kept, id) && !Option.exists(Record.get(workflow, id), (node) => isHolder(node.class_type))
    )
  }
}
