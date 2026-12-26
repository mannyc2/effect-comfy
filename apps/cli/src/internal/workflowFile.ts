/**
 * What a file that should have a workflow in it holds. That is told by its
 * bytes: a name says little about a download or a picture that was renamed.
 */
import { Bytes, Data, Effect, Option, Schema } from "effect"
import { WorkflowView } from "effect-comfy/draw"

/** A workflow in either format, or a PNG, which may have one in it. */
export type Contents = Data.TaggedEnum<{
  Json: { readonly workflow: Readonly<Record<string, unknown>> }
  Png: { readonly bytes: Uint8Array }
}>

export const Contents = Data.taggedEnum<Contents>()

/** The bytes are of something that no workflow is read from. */
export class NoWorkflow extends Schema.TaggedError<NoWorkflow, { readonly brand: unique symbol }>()("NoWorkflow", {
  message: Schema.String
}) {}

/** A workflow in JSON, in either format: the formats are told apart afterwards. */
export const decodeWorkflow = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
)

const pngSignature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export const contentsOf = (bytes: Uint8Array): Effect.Effect<Contents, NoWorkflow> => {
  if (Bytes.Equivalence(bytes.subarray(0, pngSignature.length), pngSignature)) {
    return Effect.succeed(Contents.Png({ bytes }))
  }
  return Option.isSome(WorkflowView.picture(bytes))
    ? new NoWorkflow({ message: "This picture is not a PNG, the only kind of picture that a workflow is read from" })
    : Effect.mapBoth(decodeWorkflow(new TextDecoder().decode(bytes)), {
        onFailure: () => new NoWorkflow({ message: "This is neither a workflow in JSON nor a PNG that ComfyUI saved" }),
        onSuccess: (workflow) => Contents.Json({ workflow })
      })
}
