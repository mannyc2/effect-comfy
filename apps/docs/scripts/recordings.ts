/** The versions of ComfyUI that the library's tests have a recording of, each in a folder of its name. */
import { Array, Effect, FileSystem, SemVer } from "effect"

export const recordings = "../../packages/effect-comfy/test/fixtures/comfyui"

/** The oldest first. A folder with more in its name (`0.48.0-assets`) is of a ComfyUI with other settings. */
export const recordedVersions = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const versions = Array.filter(
    Array.getSuccesses(Array.map(yield* fs.readDirectory(recordings), (name) => SemVer.parse(name))),
    ({ prerelease }) => prerelease.length === 0
  )
  return Array.map(Array.sort(versions, SemVer.Order), (version) => SemVer.format(version))
})
