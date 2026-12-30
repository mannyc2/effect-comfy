/**
 * Saving the files a prompt saved, for `comfy run --out`.
 */
import { Console, Effect, type FileSystem, type Path, type PlatformError, Predicate, Schema, Stream } from "effect"
import { CliError } from "effect/cli"
import { type ComfyClient, ComfyOutputs, ComfySchema } from "effect-comfy"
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

// The file or folder that could not be used: `directory`, or one in it.
const placeOf = ({ reason }: PlatformError.PlatformError, directory: string): string =>
  Predicate.hasProperty(reason, "pathOrDescriptor") && Predicate.isString(reason.pathOrDescriptor)
    ? reason.pathOrDescriptor
    : directory

/**
 * Saves the files a prompt saved in ComfyUI's output folder (images, videos,
 * sounds, models: not its previews) in `directory`, as `ComfyOutputs.save` does,
 * and prints each once it is saved.
 */
export const saveFiles = (
  directory: string,
  outputs: ComfySchema.Outputs
): Effect.Effect<
  void,
  UnsafeOutputPath | RpcCli.ProcedureFailed | Schema.SchemaError | Unusable,
  ComfyClient.ComfyClient | FileSystem.FileSystem | Path.Path
> =>
  ComfyOutputs.saveStream(outputs, directory, { type: "output" }).pipe(
    Stream.tap((file) => Console.error(`saved ${file}`)),
    Stream.runCount,
    Effect.flatMap((count) => (count === 0 ? Console.error(nothingSaved(directory)) : Effect.void)),
    Effect.catchTags({
      ComfyRequestError: (error) => printDeclared(error, "GetImage"),
      UnsafeOutputPath: ({ file }) => Effect.fail(new UnsafeOutputPath({ directory, file }))
    }),
    Effect.catchTag("PlatformError", (error) => Effect.fail(error).pipe(about(placeOf(error, directory))))
  )
