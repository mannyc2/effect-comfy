/**
 * Saving the files of a run (pictures, videos, sounds, 3D models) in a folder of
 * your own.
 *
 * ComfyUI names each file, and the folder it is in when the workflow names one.
 * It numbers files by what its own output folder holds, so a second ComfyUI or a
 * new container gives `ComfyUI_00001_.png` again. `save` therefore never
 * replaces a different file, and takes no name that leads out of the folder.
 *
 * @since 0.0.16
 */
import { Array, Bytes, Effect, FileSystem, Path, type PlatformError, Predicate, Schema, Stream, String } from "effect"
import { ComfyClient } from "./ComfyClient.ts"
import type { ComfyRequestError } from "./ComfyError.ts"
import { type FileFilter, filesOf, ImageRef, type Outputs } from "./ComfySchema.ts"

/**
 * ComfyUI reported a file whose name or subfolder leads out of the folder to
 * save in (a `..` or an absolute path), or is no name. None of the run's files
 * was saved.
 *
 * @since 0.0.16
 * @category errors
 */
export class UnsafeOutputPath extends Schema.TaggedError<UnsafeOutputPath, { readonly brand: unique symbol }>()(
  "UnsafeOutputPath",
  { file: ImageRef }
) {
  /**
   * @since 0.0.16
   */
  override get message(): string {
    const { filename, subfolder } = this.file
    return `Nothing was saved, as ComfyUI reported a file that would not stay in the folder to save in: "${filename}" in the subfolder "${subfolder}".`
  }
}

/**
 * Why the files of a run could not be saved.
 *
 * @since 0.0.16
 * @category errors
 */
export type SaveError = ComfyRequestError | PlatformError.PlatformError | UnsafeOutputPath

// ComfyUI on Windows separates subfolders with `\`.
const separator = /[\\/]/
const windowsDrive = /^[A-Za-z]:/

const isName = (part: string): boolean =>
  part !== "" && part !== "." && part !== ".." && !String.includes(part, "\0") && !windowsDrive.test(part)

// The folders a file is in under ComfyUI's output folder, and its name.
const partsOf = (file: ImageRef): Effect.Effect<ReadonlyArray<string>, UnsafeOutputPath> => {
  const folders = file.subfolder === "" ? [] : String.split(file.subfolder, separator)
  return Array.every(folders, (folder) => isName(folder)) && isName(file.filename) && !separator.test(file.filename)
    ? Effect.succeed([...folders, file.filename])
    : Effect.fail(new UnsafeOutputPath({ file }))
}

// What is at the path then was there before: opening it with `wx` makes a new file or fails.
const madeNoFile = ({ reason }: PlatformError.PlatformError): boolean =>
  Predicate.isTagged(reason, "AlreadyExists") || (Predicate.hasProperty(reason, "syscall") && reason.syscall === "open")

// Writes `bytes` at `target`, or beside the different files that are there
// already, as `ComfyUI_00001_ (2).png`, and gives the path they are at.
const writeBeside = Effect.fnUntraced(function* (
  target: string,
  bytes: Uint8Array
): Effect.fn.Return<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { dir, ext, name } = path.parse(target)
  for (let count = 1; ; count++) {
    const place = count === 1 ? target : path.join(dir, `${name} (${count})${ext}`)
    const isThere = yield* fs.writeFile(place, bytes, { flag: "wx" }).pipe(
      // Half a file would keep the name, as on a full disk. Interrupted, nobody
      // could say whether the file there is this one, so it is written to its end.
      Effect.tapError((error) => (madeNoFile(error) ? Effect.void : Effect.ignore(fs.remove(place, { force: true })))),
      Effect.uninterruptible,
      Effect.as(true),
      Effect.catchReason("PlatformError", "AlreadyExists", () =>
        Effect.map(fs.readFile(place), (there) => Bytes.Equivalence(there, bytes))
      )
    )
    if (isThere) {
      return place
    }
  }
})

/**
 * `save`, giving the path of each file as it is saved: to tell someone who waits
 * for many of them, or for large ones.
 *
 * @since 0.0.16
 * @category saving
 */
export const saveStream = (
  outputs: Outputs,
  directory: string,
  filter?: FileFilter
): Stream.Stream<string, SaveError, ComfyClient | FileSystem.FileSystem | Path.Path> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      // Every file has its place before the first is saved.
      const placed = yield* Effect.forEach(filesOf(outputs, filter), (file) =>
        Effect.map(partsOf(file), (parts) => ({ file, target: path.join(directory, ...parts) }))
      )
      return Stream.mapEffect(Stream.fromIterable(placed), ({ file, target }) =>
        Effect.gen(function* () {
          const bytes = yield* comfy("GetImage", file)
          yield* fs.makeDirectory(path.dirname(target), { recursive: true })
          return yield* writeBeside(target, bytes)
        })
      )
    })
  )

/**
 * Saves the files of a run in `directory`, in the subfolders they have in
 * ComfyUI, and gives the path of each. The folder is made when it is not there.
 *
 * It saves what `ComfySchema.filesOf` finds, previews included, which are in
 * ComfyUI's temp folder. `{ type: "output" }` leaves those out, and `nodeId`
 * picks the files of one node.
 *
 * A file that is there already with other content stays, and the new one is saved
 * beside it, as `ComfyUI_00001_ (2).png`. One with the same content is not
 * written again, unless two saves write it at the same moment. A name that leads
 * out of `directory` fails with `UnsafeOutputPath` before any file is saved.
 *
 * Each file is held whole while it is saved. For a long video, write
 * `GetImageStream` to a file yourself.
 *
 * **Example** (Running a workflow and saving its pictures)
 *
 * ```ts import.meta.vitest
 * import { Effect, FileSystem, Path } from "effect"
 * import { ComfyClient, ComfyOutputs, ComfySchema } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const program = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img }))
 *   return yield* ComfyOutputs.save(outputs, "pictures")
 * })
 *
 * // In a program of your own: NodeServices.layer, or BunServices.layer.
 * const Files = FileSystem.layerNoop({ makeDirectory: () => Effect.void, writeFile: () => Effect.void })
 *
 * await Effect.runPromise(Effect.provide(program, [FakeComfy.layerClient, Files, Path.layer])) // => ["pictures/ComfyUI_00001_.png"]
 * ```
 *
 * @since 0.0.16
 * @category saving
 */
export const save = (
  outputs: Outputs,
  directory: string,
  filter?: FileFilter
): Effect.Effect<ReadonlyArray<string>, SaveError, ComfyClient | FileSystem.FileSystem | Path.Path> =>
  Stream.runCollect(saveStream(outputs, directory, filter))
