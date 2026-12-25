/**
 * A workflow that someone opens here: the JSON that ComfyUI's editor saves,
 * what ComfyUI is sent to run, or a PNG that has either in it, as each picture
 * does that ComfyUI makes.
 */
import { Array, Effect, Option, Record, Result, Schema } from "effect"
import { ApiWorkflow, EditorWorkflow, type NodeSpec, PngMetadata } from "effect-comfy/workflow"
import { CannotRead } from "./files.ts"

export interface Found {
  /** With a place for each node. */
  readonly editor: EditorWorkflow.EditorWorkflow
  /** Whether the file is a picture that the workflow made. */
  readonly isResult: boolean
}

const signature = [0x89, 0x50, 0x4e, 0x47]
const isPng = (bytes: Uint8Array): boolean => Array.every(signature, (byte, index) => bytes.at(index) === byte)

const parsed = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))
const nodesOf = Schema.decodeUnknownEffect(ApiWorkflow.Nodes)
/** What `POST /prompt` takes has the workflow in it. */
const Posted = Schema.Struct({ prompt: Schema.Record(Schema.String, Schema.Unknown) })
const postedIn = Schema.decodeUnknownOption(Posted)

const noWorkflow = new CannotRead({
  reason: "There is no workflow in this file. Open a JSON file that ComfyUI saved, or a PNG that it made."
})
// ComfyUI also puts the workflow in films, sound and other kinds of pictures.
const neither = new CannotRead({
  reason:
    "This site reads JSON and PNG files, and this is neither. If ComfyUI made it, open it there, and save the workflow as a file."
})

/** What is wrong with the file is said as whoever read it says it. */
const told = <A, E extends { readonly message: string }>(self: Effect.Effect<A, E>) =>
  Effect.mapError(self, ({ message }) => new CannotRead({ reason: message }))

const inPng = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const [graph, prompt] = yield* told(
    Effect.all([PngMetadata.text(bytes, "workflow"), PngMetadata.text(bytes, "prompt")])
  )
  return yield* Option.match(
    Option.orElse(graph, () => prompt),
    {
      onNone: () =>
        new CannotRead({
          reason: "This PNG has no workflow in it. Many sites take it out of the pictures that people put there."
        }),
      onSome: (text) =>
        Effect.mapBoth(parsed(text), {
          onFailure: () => new CannotRead({ reason: "The workflow in this PNG is not JSON that this site can read." }),
          onSuccess: (workflow) => ({ workflow, isResult: Option.isSome(prompt) })
        })
    }
  )
})

const listed = (names: ReadonlyArray<string>): string =>
  names.length > 3 ? `${Array.join(Array.take(names, 3), ", ")} and ${names.length - 3} more` : Array.join(names, ", ")

/** What ComfyUI is sent says nothing of how it looks, so the nodes get places here. */
const laidOut = Effect.fnUntraced(function* (
  workflow: ApiWorkflow.Nodes,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
) {
  const classes = Array.dedupe(Array.map(Record.values(workflow), ({ class_type }) => class_type))
  const unknown = Array.filter(classes, (name) => !Record.has(specs, name))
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
  const { isResult, workflow } = isPng(bytes)
    ? yield* inPng(bytes)
    : {
        workflow: yield* Effect.mapError(parsed(new TextDecoder().decode(bytes)), () => neither),
        isResult: false
      }
  if (EditorWorkflow.isEditorFormat(workflow)) {
    return { editor: yield* told(EditorWorkflow.decode(workflow)), isResult }
  }
  const nodes = yield* Effect.mapError(
    nodesOf(Option.match(postedIn(workflow), { onNone: () => workflow, onSome: ({ prompt }): unknown => prompt })),
    () => noWorkflow
  )
  const specs = yield* specsFor(Array.dedupe(Array.map(Record.values(nodes), ({ class_type }) => class_type)))
  return { editor: yield* told(laidOut(nodes, specs)), isResult }
})
