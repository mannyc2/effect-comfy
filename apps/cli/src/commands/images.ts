/**
 * `comfy get-image` and `comfy upload-image`: binary file transfer commands
 * that read and write local files rather than passing raw bytes as JSON.
 */
import { Console, Effect, FileSystem, Option, Path, type PlatformError, Schema, Sink, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { ComfyClient, ComfySchema } from "effect-comfy"
import type { RpcCli } from "effect-comfy/cli"
import { printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"

const ImageRefJson = Schema.fromJsonString(Schema.toCodecJson(ComfySchema.ImageRef), { space: 2 })

/**
 * `comfy get-image <filename> --out <file> [--subfolder ...] [--type output|input|temp] [--channel rgb|a]`:
 * downloads a file from ComfyUI and writes it to `--out` as it arrives, so a
 * video is never held in memory whole. `--out` is opened only once ComfyUI
 * answered with the first bytes, so a missing file leaves it as it was; a
 * download that breaks off removes what it wrote.
 */
export const getImage: Subcommand<
  "get-image",
  PlatformError.PlatformError | Schema.SchemaError | RpcCli.ProcedureFailed,
  ComfyClient.ComfyClient | FileSystem.FileSystem | Path.Path
> = Command.make(
  "get-image",
  {
    filename: Argument.String("filename").pipe(Argument.withDescription("File name reported by ComfyUI")),
    out: Flag.Path("out").pipe(Flag.withDescription("Local file path to write the downloaded bytes to")),
    subfolder: Flag.String("subfolder").pipe(
      Flag.withDescription("Subfolder under ComfyUI's folder"),
      Flag.withDefault("")
    ),
    type: Flag.Literals("type", ComfySchema.FolderType.literals).pipe(
      Flag.withDescription("ComfyUI folder: output (default), input, or temp"),
      Flag.withDefault("output")
    ),
    channel: Flag.Literals("channel", ComfySchema.ImageChannel.literals).pipe(
      Flag.withDescription('Have ComfyUI write a PNG of the image\'s colors ("rgb") or of its alpha on black ("a")'),
      Flag.optional
    )
  },
  Effect.fnUntraced(function* ({ channel, filename, out, subfolder, type }) {
    const comfy = yield* ComfyClient.ComfyClient
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const download = comfy("GetImageStream", {
      filename,
      subfolder,
      type,
      channel: Option.getOrUndefined(channel)
    }).pipe(Stream.catchTag("ComfyRequestError", (error) => Stream.fromEffect(printDeclared(error, "GetImageStream"))))
    yield* Effect.scoped(
      Effect.gen(function* () {
        const [first, rest] = yield* Stream.peel(download, Sink.take(1))
        const dir = path.dirname(out)
        if (dir !== "" && dir !== ".") {
          yield* fs.makeDirectory(dir, { recursive: true })
        }
        // Opened on its own: what is at `out` and cannot be opened was there before.
        const file = yield* fs.open(out, { flag: "w" })
        yield* Stream.runForEach(Stream.concat(Stream.fromIterable(first), rest), (bytes) => file.writeAll(bytes)).pipe(
          Effect.onError(() => Effect.ignore(fs.remove(out)))
        )
      })
    )
    yield* Console.log(out)
  })
).pipe(Command.withDescription("Download an image or file stored on ComfyUI to a local path."))

/**
 * `comfy upload-image <file> [--name ...] [--subfolder ...] [--type input|output|temp] [--overwrite]`:
 * uploads a local file to ComfyUI and prints the resulting `ImageRef` as JSON.
 */
export const uploadImage: Subcommand<
  "upload-image",
  PlatformError.PlatformError | Schema.SchemaError | RpcCli.ProcedureFailed,
  ComfyClient.ComfyClient | FileSystem.FileSystem | Path.Path
> = Command.make(
  "upload-image",
  {
    file: Argument.File("file", { mustExist: true }).pipe(Argument.withDescription("Local file to upload")),
    name: Flag.String("name").pipe(
      Flag.withDescription("Remote filename (defaults to the local file's basename)"),
      Flag.optional
    ),
    subfolder: Flag.String("subfolder").pipe(Flag.withDescription("Subfolder under ComfyUI's folder"), Flag.optional),
    type: Flag.Literals("type", ComfySchema.FolderType.literals).pipe(
      Flag.withDescription("Destination folder: input (default), output, or temp"),
      Flag.withDefault("input")
    ),
    overwrite: Flag.Boolean("overwrite").pipe(
      Flag.withDescription("Overwrite an existing file with the same name"),
      Flag.withDefault(false)
    )
  },
  Effect.fnUntraced(function* ({ file, name, overwrite, subfolder, type }) {
    const comfy = yield* ComfyClient.ComfyClient
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const image = yield* fs.readFile(file)
    const filename = Option.getOrElse(name, () => path.basename(file))
    const ref = yield* comfy("UploadImage", {
      image,
      filename,
      subfolder: Option.getOrUndefined(subfolder),
      type,
      overwrite
    }).pipe(Effect.catchTag("ComfyRequestError", (error) => printDeclared(error, "UploadImage")))
    yield* Console.log(yield* Schema.encodeEffect(ImageRefJson)(ref))
  })
).pipe(Command.withDescription("Upload a local image to ComfyUI and print its ImageRef as JSON."))

/**
 * `comfy upload-mask <file> --original-filename <name> [--original-subfolder ...] [--original-type input|output|temp] [--name ...] [--subfolder ...] [--type input|output|temp] [--overwrite]`:
 * uploads a local mask image applied to an existing image on ComfyUI and prints the resulting `ImageRef` as JSON.
 */
export const uploadMask: Subcommand<
  "upload-mask",
  PlatformError.PlatformError | Schema.SchemaError | RpcCli.ProcedureFailed,
  ComfyClient.ComfyClient | FileSystem.FileSystem | Path.Path
> = Command.make(
  "upload-mask",
  {
    file: Argument.File("file", { mustExist: true }).pipe(Argument.withDescription("Local mask image file to upload")),
    originalFilename: Flag.String("original-filename").pipe(
      Flag.withDescription("Filename of the existing ComfyUI image this mask applies to")
    ),
    originalSubfolder: Flag.String("original-subfolder").pipe(
      Flag.withDescription("Subfolder of the existing ComfyUI image"),
      Flag.withDefault("")
    ),
    originalType: Flag.Literals("original-type", ComfySchema.FolderType.literals).pipe(
      Flag.withDescription("Folder of the existing ComfyUI image: input (default), output, or temp"),
      Flag.withDefault("input")
    ),
    name: Flag.String("name").pipe(
      Flag.withDescription("Remote filename (defaults to the local file's basename)"),
      Flag.optional
    ),
    subfolder: Flag.String("subfolder").pipe(Flag.withDescription("Subfolder under ComfyUI's folder"), Flag.optional),
    type: Flag.Literals("type", ComfySchema.FolderType.literals).pipe(
      Flag.withDescription("Destination folder: input (default), output, or temp"),
      Flag.withDefault("input")
    ),
    overwrite: Flag.Boolean("overwrite").pipe(
      Flag.withDescription("Overwrite an existing file with the same name"),
      Flag.withDefault(false)
    )
  },
  Effect.fnUntraced(function* ({
    file,
    name,
    originalFilename,
    originalSubfolder,
    originalType,
    overwrite,
    subfolder,
    type
  }) {
    const comfy = yield* ComfyClient.ComfyClient
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const image = yield* fs.readFile(file)
    const filename = Option.getOrElse(name, () => path.basename(file))
    const ref = yield* comfy("UploadMask", {
      image,
      filename,
      originalRef: {
        filename: originalFilename,
        subfolder: originalSubfolder,
        type: originalType
      },
      subfolder: Option.getOrUndefined(subfolder),
      type,
      overwrite
    }).pipe(Effect.catchTag("ComfyRequestError", (error) => printDeclared(error, "UploadMask")))
    yield* Console.log(yield* Schema.encodeEffect(ImageRefJson)(ref))
  })
).pipe(
  Command.withDescription("Upload a local mask image for an existing ComfyUI image and print its ImageRef as JSON.")
)
