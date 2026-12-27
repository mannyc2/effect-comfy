/**
 * A workflow that someone opens here: the JSON that ComfyUI's editor saves,
 * what ComfyUI is sent to run, or a PNG that has either in it, as each picture
 * does that ComfyUI makes.
 */
import { Array, Effect, Option, Record, Result, Schema } from "effect"
import { ApiWorkflow, EditorWorkflow, type NodeSpec, PngMetadata, Workflow } from "effect-comfy/workflow"
import { CannotRead } from "./files.ts"

export interface Found {
  /** With a place for each node. */
  readonly editor: EditorWorkflow.EditorWorkflow
  /** Whether the file is a picture that the workflow made. */
  readonly isResult: boolean
}

/** What is wrong with the file is said as whoever read it says it. */
const told = <A, E extends { readonly message: string }>(self: Effect.Effect<A, E>) =>
  Effect.mapError(self, ({ message }) => new CannotRead({ reason: message }))

/** What `POST /prompt` takes has the workflow in it. */
const postedIn = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ prompt: Schema.Unknown })))

const workflowIn = (bytes: Uint8Array): Effect.Effect<Workflow.Workflow, CannotRead> =>
  Effect.catchTag(told(Workflow.fromBytes(bytes, { prefer: "editor" })), "CannotRead", (refused) =>
    Effect.mapError(
      Effect.flatMap(postedIn(new TextDecoder().decode(bytes)), ({ prompt }) => Workflow.decode(prompt)),
      () => refused
    )
  )

const listed = (names: ReadonlyArray<string>): string =>
  names.length > 3 ? `${Array.join(Array.take(names, 3), ", ")} and ${names.length - 3} more` : Array.join(names, ", ")

/** What ComfyUI is sent says nothing of how it looks, so the nodes get places here. */
const laidOut = Effect.fnUntraced(function* (
  workflow: ApiWorkflow.ApiWorkflow,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
) {
  const unknown = Array.filter(ApiWorkflow.classTypes(workflow), (name) => !Record.has(specs, name))
  if (Array.isReadonlyArrayNonEmpty(unknown)) {
    return yield* new CannotRead({
      reason: `This is in the format that ComfyUI runs, which leaves out what nodes look like, and this site doesn’t know ${listed(unknown)}. Save the workflow from the editor, and open that.`
    })
  }
  const whole = yield* Effect.result(EditorWorkflow.fromApi(workflow, specs, { nodeIds: "keep" }))
  return Result.isSuccess(whole)
    ? whole.success
    : yield* EditorWorkflow.fromApi(workflow, specs, { nodeIds: "keep", unplaceable: "drop" })
})

export const read = Effect.fnUntraced(function* (
  bytes: Uint8Array,
  /** What is known of node classes. */
  specsFor: (classTypes: ReadonlyArray<string>) => Effect.Effect<Readonly<Record<string, NodeSpec.NodeSpec>>>
): Effect.fn.Return<Found, CannotRead> {
  const workflow = yield* workflowIn(bytes)
  const isResult = Option.isSome(yield* Effect.option(PngMetadata.workflow(bytes)))
  if (Workflow.isEditor(workflow)) {
    return { editor: workflow, isResult }
  }
  const specs = yield* specsFor(ApiWorkflow.classTypes(workflow))
  return { editor: yield* told(laidOut(workflow, specs)), isResult }
})
