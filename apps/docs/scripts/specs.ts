/** The node classes of the newest ComfyUI that the library's tests have a recording of. */
import { Array, Effect, FileSystem, Predicate, Record, Schema, Stream } from "effect"
import { Zip } from "effect/encoding"
import { NodeSpec } from "effect-comfy/workflow"
import { recordedVersions, recordings } from "./recordings.ts"

const texts = new Set(["description", "tooltip", "output_tooltips"])

/** An input can have such a name too, and has no text there but its type. */
const isText = (name: string, value: unknown): boolean =>
  texts.has(name) && (Predicate.isString(value) || name === "output_tooltips")

/**
 * The names, types and values, without what ComfyUI says of its nodes, their
 * inputs and their outputs: those are texts of a project under the GPL, and the
 * site has none of them, as `src/pages/Licences.ts` says.
 */
export const withoutTexts = (value: unknown): unknown =>
  Array.isArray(value)
    ? Array.map(value, (each) => withoutTexts(each))
    : Predicate.isObject(value)
      ? Record.map(
          Record.filter(value, (each, name) => !isText(name, each)),
          (each) => withoutTexts(each)
        )
      : value

export const nodeSpecs = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const newest = yield* Effect.fromOption(Array.last(yield* recordedVersions))
  const text = yield* fs.stream(`${recordings}/${newest}/recording.zip`).pipe(
    Stream.pipeThroughChannel(Zip.decode()),
    Stream.filter((entry) => entry.header.path === "object_info.json"),
    Stream.mapEffect((entry) => Stream.mkString(Stream.decodeText(entry.body))),
    Stream.runHead,
    Effect.flatMap((found) => Effect.fromOption(found))
  )
  const recorded = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text)
  const definitions = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(withoutTexts(recorded))
  return { version: newest, definitions, specs: NodeSpec.fromObjectInfo(definitions) }
})
