/**
 * Saving the files a prompt saved, for `comfy run --out`.
 */
import { Array, Bytes, Console, Effect, FileSystem, Option, Path, type PlatformError, Schema, String } from "effect"
import { CliError } from "effect/cli"
import { ComfyClient, ComfySchema } from "effect-comfy"
import type { RpcCli } from "effect-comfy/cli"
import { printDeclared } from "./printError.ts"
import { about, type Unusable } from "./unusable.ts"

/**
 * ComfyUI reported a file whose subfolder or name would not keep it inside the
 * `--out` directory (a `..` in either, or an empty name), so none was saved.
 */
export class UnsafeOutputPath extends Schema.TaggedError<UnsafeOutputPath, { readonly brand: unique symbol }>()(
  "UnsafeOutputPath",
  { directory: Schema.String, file: ComfySchema.ImageRef }
) {
  override get [CliError.userMessage](): string {
    return `comfy run: saved nothing in ${this.directory}, as ComfyUI reported a file whose subfolder or name would not keep it inside: "${this.file.filename}" in the subfolder "${this.file.subfolder}"`
  }
}

/** What `--out` says when the prompt saved no file for it. */
export const nothingSaved = (directory: string): string =>
  `comfy run: saved nothing in ${directory}, as the prompt saved no file in ComfyUI's output folder (previews, such as PreviewImage's, stay in its temp folder)`

// ComfyUI on Windows separates subfolders with `\`.
const separator = /[\\/]/
const windowsDrive = /^[A-Za-z]:/

const isName = (part: string): boolean =>
  part !== "" && part !== "." && part !== ".." && !String.includes(part, "\0") && !windowsDrive.test(part)

// The path a file has under ComfyUI's output folder, part by part, or none
// when a part would climb out of the directory it is saved in, name an
// absolute or drive-prefixed path, repeat a separator, or hold a null byte.
const pathParts = (file: ComfySchema.ImageRef): Option.Option<ReadonlyArray<string>> => {
  const folders = file.subfolder === "" ? [] : String.split(file.subfolder, separator)
  return Array.every(folders, (folder) => isName(folder)) && isName(file.filename) && !separator.test(file.filename)
    ? Option.some([...folders, file.filename])
    : Option.none()
}

// Confirms the resolved path lands strictly inside `root`.
const isContained = (path: Path.Path, root: string, target: string): boolean => {
  const relative = path.relative(root, path.resolve(target))
  return (
    relative !== "" && relative !== ".." && !String.startsWith(relative, `..${path.sep}`) && !path.isAbsolute(relative)
  )
}

// Saves `bytes` at `target` and gives the path they are at. ComfyUI numbers
// files by what its own output folder holds, so a new container or a second
// GPU starts again at `ComfyUI_00001_.png`: a different file already there is
// kept, and this one becomes `ComfyUI_00001_ (2).png`, or the next one free.
const saveBeside = Effect.fnUntraced(function* (
  target: string,
  bytes: Uint8Array
): Effect.fn.Return<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { dir, ext, name } = path.parse(target)
  for (let count = 1; ; count++) {
    const place = count === 1 ? target : path.join(dir, `${name} (${count})${ext}`)
    const isSaved = yield* fs.writeFile(place, bytes, { flag: "wx" }).pipe(
      Effect.as(true),
      Effect.catchReason("PlatformError", "AlreadyExists", () =>
        Effect.map(fs.readFile(place), (there) => Bytes.Equivalence(there, bytes))
      )
    )
    if (isSaved) {
      return place
    }
  }
})

/**
 * Saves the files a prompt saved in ComfyUI's output folder (images, videos,
 * sounds, models: not its previews) in `directory`, in the subfolders they
 * have there, beside a different file of the same name. Every file is placed
 * before any is saved, so one that would land outside the directory leaves it
 * as it was.
 */
export const saveFiles = Effect.fnUntraced(function* (
  directory: string,
  outputs: ComfySchema.Outputs
): Effect.fn.Return<
  void,
  UnsafeOutputPath | RpcCli.ProcedureFailed | Schema.SchemaError | Unusable,
  ComfyClient.ComfyClient | FileSystem.FileSystem | Path.Path
> {
  const comfy = yield* ComfyClient.ComfyClient
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(directory)
  const files = yield* Effect.forEach(
    Array.filter(ComfySchema.filesOf(outputs), (file) => file.type === "output"),
    (file) =>
      Option.match(
        Option.filter(
          Option.map(pathParts(file), (parts) => path.join(directory, ...parts)),
          (target) => isContained(path, root, target)
        ),
        {
          onNone: () => Effect.fail(new UnsafeOutputPath({ directory, file })),
          onSome: (target) => Effect.succeed({ file, target })
        }
      )
  )
  if (!Array.isReadonlyArrayNonEmpty(files)) {
    return yield* Console.error(nothingSaved(directory))
  }
  return yield* Effect.forEach(
    files,
    ({ file, target }) =>
      Effect.gen(function* () {
        const bytes = yield* comfy("GetImage", file).pipe(Effect.catch((error) => printDeclared(error, "GetImage")))
        const saved = yield* about(target)(
          Effect.andThen(fs.makeDirectory(path.dirname(target), { recursive: true }), saveBeside(target, bytes))
        )
        yield* Console.error(`saved ${saved}`)
      }),
    { discard: true }
  )
})
