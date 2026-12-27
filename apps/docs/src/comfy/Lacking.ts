/** What someone's ComfyUI hasn't that a workflow needs. */
import { Array, Effect, Predicate, Record, Schema } from "effect"
import { Query } from "effect/ui"
import { ApiWorkflow } from "effect-comfy/workflow"
import { chunk } from "../app/chunk.ts"
import { once } from "../app/once.ts"
import { Finding } from "../describe/findings.ts"
import { Comfys, withComfy } from "./Comfys.ts"

export const Lacking = Schema.Struct({
  /** Model files, as the workflow names them. */
  files: Schema.Array(Schema.String),
  /** Files that it was seen to have. One that is in neither list is with a node that it doesn't know, or that takes any text. */
  has: Schema.Array(Schema.String),
  /** Files that it reads from ComfyUI's input folder. */
  inputs: Schema.Array(Schema.String),
  /** Classes of nodes. */
  classes: Schema.Array(Schema.String),
  /** About each of them, at the input that names it. */
  findings: Schema.Array(Finding)
})
export type Lacking = typeof Lacking.Type

const isNothing = ({ classes, files, inputs }: Lacking): boolean => classes.length + files.length + inputs.length === 0

/** It didn't answer, or what asks it didn't load. Nobody can say then what it has. */
export class NoAnswer extends Schema.TaggedError<NoAnswer, { readonly brand: unique symbol }>()("NoAnswer", {
  cause: Schema.Defect()
}) {}

/** Asks again for as long as something is missing, so that a file that has come is seen, or the ComfyUI itself. */
export class GetLacking extends Query.Service<GetLacking>()("docs/GetLacking", {
  args: {
    address: Schema.String,
    /** Its nodes with the files that they name. What else is set in them makes no difference. */
    nodes: ApiWorkflow.ApiWorkflow
  },
  success: Lacking,
  error: NoAnswer,
  staleTime: "20 seconds",
  refetchInterval: (result) =>
    Predicate.isTagged(result, "Success") && isNothing(result.value) ? undefined : "15 seconds"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const comfys = yield* Comfys
      const checking = yield* once(chunk(() => import("./check.ts")))
      return ({ address, nodes }) =>
        Effect.mapError(
          Effect.flatMap(checking, ({ check }) => withComfy(check(nodes), comfys, address)),
          (cause) => new NoAnswer({ cause })
        )
    })
  )
}

const isFile = (value: unknown): boolean => Predicate.isString(value) && /\.[a-z\d]{2,11}$/i.test(value)

/** What of a workflow a ComfyUI may lack. It stays the same while a number or a prompt changes. */
export const needsIn = (workflow: ApiWorkflow.ApiWorkflow): ApiWorkflow.ApiWorkflow =>
  Record.map(workflow, ({ class_type: classType, inputs }) => ({
    class_type: classType,
    inputs: Record.filter(inputs, (each) => isFile(each))
  }))

/** The remarks about a workflow, with those about a ComfyUI that can't run it first. */
export const withLacking = (findings: ReadonlyArray<Finding>, lacking: Lacking | undefined): ReadonlyArray<Finding> => {
  const own = lacking?.findings ?? []
  // The site's own check says of a node that it doesn't know it. What the ComfyUI says of it is what counts.
  return own.length === 0
    ? findings
    : [...own, ...Array.filter(findings, ({ id }) => !Array.some(own, (each) => each.id === id))]
}
