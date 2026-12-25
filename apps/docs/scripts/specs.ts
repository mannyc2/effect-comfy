/** The node classes of the newest ComfyUI that the library's tests have a recording of. */
import { Array, Effect, FileSystem, Schema, SemVer, Stream } from "effect"
import { Zip } from "effect/encoding"
import { NodeSpec } from "effect-comfy/workflow"

const recordings = "../../packages/effect-comfy/test/fixtures/comfyui"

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
  const definitions = yield* Schema.decodeEffect(Schema.fromJsonString(NodeSpec.ObjectInfo))(text)
  return { version: newest, definitions, specs: NodeSpec.fromObjectInfo(definitions) }
})
