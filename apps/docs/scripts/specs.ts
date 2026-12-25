/** The node classes of the newest ComfyUI that the library's tests have a recording of. */
import { Array, Effect, FileSystem, Predicate, Record, Schema, SemVer, Stream } from "effect"
import { Zip } from "effect/encoding"
import { NodeSpec } from "effect-comfy/workflow"

const recordings = "../../packages/effect-comfy/test/fixtures/comfyui"

/**
 * Whether the site has what ComfyUI says of its nodes, their inputs and their
 * outputs. Those are texts of a project under the GPL. With `false`, the site
 * has the names, types and values alone, and `src/pages/Licences.ts` has to say so.
 */
const withTexts = true

const texts = new Set(["description", "tooltip", "output_tooltips"])

/** An input can have such a name too, and has no text there but its type. */
const isText = (name: string, value: unknown): boolean =>
  texts.has(name) && (Predicate.isString(value) || name === "output_tooltips")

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
  // A folder with more in its name (`0.48.0-assets`) is of a ComfyUI with other settings.
  const versions = Array.filter(
    Array.getSuccesses(Array.map(yield* fs.readDirectory(recordings), (name) => SemVer.parse(name))),
    ({ prerelease }) => prerelease.length === 0
  )
  const newest = SemVer.format(yield* Effect.fromOption(Array.last(Array.sort(versions, SemVer.Order))))
  const text = yield* fs.stream(`${recordings}/${newest}/recording.zip`).pipe(
    Stream.pipeThroughChannel(Zip.decode()),
    Stream.filter((entry) => entry.header.path === "object_info.json"),
    Stream.mapEffect((entry) => Stream.mkString(Stream.decodeText(entry.body))),
    Stream.runHead,
    Effect.flatMap((found) => Effect.fromOption(found))
  )
  const recorded = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text)
  const definitions = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(
    withTexts ? recorded : withoutTexts(recorded)
  )
  return { version: newest, definitions, specs: NodeSpec.fromObjectInfo(definitions) }
})
