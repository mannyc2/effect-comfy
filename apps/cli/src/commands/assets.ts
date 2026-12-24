/**
 * The asset commands that move files, as `images.ts` does, or take tags:
 * `--tags` already picks a backend on every client command, so an asset's are
 * `--tag`, repeated, or arguments.
 */
import {
  Array,
  Console,
  Effect,
  FileSystem,
  Option,
  Path,
  type PlatformError,
  Schema,
  type Scope,
  Stream
} from "effect"
import { Argument, Command, Flag } from "effect/cli"
import type { Headers } from "effect/http"
import { RpcClient } from "effect/rpc"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { RpcCli } from "effect-comfy/cli"
import { writeDownload } from "../internal/download.ts"
import { printDeclared } from "../internal/printError.ts"
import type { Subcommand } from "../internal/subcommand.ts"

const CreatedAssetJson = Schema.fromJsonString(Schema.toCodecJson(ComfySchema.CreatedAsset), { space: 2 })
const TagsAddedJson = Schema.fromJsonString(Schema.toCodecJson(ComfySchema.AssetTagsAdded), { space: 2 })
const TagsRemovedJson = Schema.fromJsonString(Schema.toCodecJson(ComfySchema.AssetTagsRemoved), { space: 2 })
const UserMetadata = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

const assetId = Argument.String("id").pipe(
  Argument.withSchema(ComfySchema.AssetId),
  Argument.withDescription("The asset's id, from list-assets")
)

// The tags to add or remove: one at least, as ComfyUI asks.
const changedTags = Argument.String("tag").pipe(
  Argument.withSchema(ComfySchema.AssetTag),
  Argument.withDescription("A tag; give as many as you like"),
  Argument.variadic({ min: 1 }),
  Argument.filterMap(
    (tags) => (Array.isReadonlyArrayNonEmpty(tags) ? Option.some(tags) : Option.none()),
    () => "at least one tag"
  )
)

// What `upload-asset` and `create-asset-from-hash` say of the asset they make.
const describing = {
  name: Flag.String("name").pipe(Flag.withDescription("The asset's name"), Flag.optional),
  userMetadata: Flag.String("user-metadata").pipe(
    Flag.withSchema(UserMetadata),
    Flag.withDescription("A JSON object of your own to keep with the asset"),
    Flag.optional
  ),
  previewId: Flag.String("preview-id").pipe(
    Flag.withSchema(ComfySchema.AssetId),
    Flag.withDescription("The id of the asset to show as this one's preview"),
    Flag.optional
  )
}

const tagFlag = (description: string) =>
  Flag.String("tag").pipe(Flag.withSchema(ComfySchema.AssetTag), Flag.withDescription(description), Flag.atLeast(0))

const mimeTypeFlag = (description: string) =>
  Flag.String("mime-type").pipe(Flag.withDescription(description), Flag.optional)

/**
 * `comfy get-asset-content <id> --out <file>`: downloads an asset's file and
 * writes it to `--out` as it arrives.
 */
export const getAssetContent: Subcommand<
  "get-asset-content",
  PlatformError.PlatformError | Schema.SchemaError | RpcCli.ProcedureFailed,
  ComfyClient.ComfyClient | FileSystem.FileSystem | Path.Path
> = Command.make(
  "get-asset-content",
  {
    id: assetId,
    out: Flag.Path("out").pipe(Flag.withDescription("Local file path to write the downloaded bytes to"))
  },
  Effect.fnUntraced(function* ({ id, out }) {
    const comfy = yield* ComfyClient.ComfyClient
    const download = comfy("GetAssetContentStream", { id }).pipe(
      Stream.catch((error) => Stream.fromEffect(printDeclared(error, "GetAssetContentStream")))
    )
    yield* writeDownload(download, out)
    yield* Console.log(out)
  })
).pipe(Command.withDescription("Download an asset's file to a local path."))

/**
 * `comfy upload-asset <file> [--tag input ...] [--name ...] [--hash ...] [--user-metadata <json>] [--mime-type ...] [--preview-id ...]`:
 * uploads a local file as an asset and prints the asset as JSON.
 */
export const uploadAsset: Subcommand<
  "upload-asset",
  PlatformError.PlatformError | Schema.SchemaError | RpcCli.ProcedureFailed,
  ComfyClient.ComfyClient | FileSystem.FileSystem | Path.Path
> = Command.make(
  "upload-asset",
  {
    file: Argument.File("file", { mustExist: true }).pipe(Argument.withDescription("Local file to upload")),
    tags: tagFlag(
      "A tag; repeat for more. ComfyUI stores the file in the folder the tags name: exactly one of input, output and models, and with models one model_type:<folder>, such as model_type:loras"
    ),
    hash: Flag.String("hash").pipe(
      Flag.withSchema(ComfySchema.AssetHash),
      Flag.withDescription("The blake3:<digest> the file must have; ComfyUI refuses the upload when it does not"),
      Flag.optional
    ),
    mimeType: mimeTypeFlag(
      "The file's MIME type. When left out, ComfyUI guesses it from the file's name, but gives none to bytes it already had"
    ),
    ...describing
  },
  Effect.fnUntraced(function* ({ file, hash, mimeType, name, previewId, tags, userMetadata }) {
    const comfy = yield* ComfyClient.ComfyClient
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const asset = yield* comfy("UploadAsset", {
      content: yield* fs.readFile(file),
      filename: path.basename(file),
      tags,
      hash: Option.getOrUndefined(hash),
      name: Option.getOrUndefined(name),
      userMetadata: Option.getOrUndefined(userMetadata),
      mimeType: Option.getOrUndefined(mimeType),
      previewId: Option.getOrUndefined(previewId)
    }).pipe(Effect.catch((error) => printDeclared(error, "UploadAsset")))
    yield* Console.log(yield* Schema.encodeEffect(CreatedAssetJson)(asset))
  })
).pipe(Command.withDescription("Upload a local file to ComfyUI as an asset and print the asset as JSON."))

/**
 * `comfy create-asset-from-hash <hash> [--tag ...] [--name ...] [--user-metadata <json>] [--mime-type ...] [--preview-id ...]`:
 * makes an asset of a file ComfyUI already has and prints it as JSON.
 */
export const createAssetFromHash: Subcommand<
  "create-asset-from-hash",
  Schema.SchemaError | RpcCli.ProcedureFailed,
  ComfyClient.ComfyClient
> = Command.make(
  "create-asset-from-hash",
  {
    hash: Argument.String("hash").pipe(
      Argument.withSchema(ComfySchema.AssetHash),
      Argument.withDescription("blake3: and the file's BLAKE3 digest in lowercase hex")
    ),
    tags: tagFlag("A tag of your own; repeat for more. Tags do not move the file"),
    mimeType: mimeTypeFlag("The file's MIME type; the asset has none when it is left out"),
    ...describing
  },
  Effect.fnUntraced(function* ({ hash, mimeType, name, previewId, tags, userMetadata }) {
    const comfy = yield* ComfyClient.ComfyClient
    const asset = yield* comfy("CreateAssetFromHash", {
      hash,
      tags,
      name: Option.getOrUndefined(name),
      userMetadata: Option.getOrUndefined(userMetadata),
      mimeType: Option.getOrUndefined(mimeType),
      previewId: Option.getOrUndefined(previewId)
    }).pipe(Effect.catch((error) => printDeclared(error, "CreateAssetFromHash")))
    yield* Console.log(yield* Schema.encodeEffect(CreatedAssetJson)(asset))
  })
).pipe(
  Command.withDescription(
    "Make an asset of a file ComfyUI already has, by its BLAKE3 hash, without uploading it. Needs a ComfyUI started with --enable-asset-hashing too."
  )
)

/** `comfy add-asset-tags <id> <tag...>`: prints which tags were added, and which the asset had. */
export const addAssetTags: Subcommand<
  "add-asset-tags",
  Schema.SchemaError | RpcCli.ProcedureFailed,
  ComfyClient.ComfyClient
> = Command.make(
  "add-asset-tags",
  { id: assetId, tags: changedTags },
  Effect.fnUntraced(function* ({ id, tags }) {
    const comfy = yield* ComfyClient.ComfyClient
    const added = yield* comfy("AddAssetTags", { id, tags }).pipe(
      Effect.catch((error) => printDeclared(error, "AddAssetTags"))
    )
    yield* Console.log(yield* Schema.encodeEffect(TagsAddedJson)(added))
  })
).pipe(Command.withDescription("Add tags to an asset. Tags it already has stay as they are."))

/**
 * `comfy remove-asset-tags <id> <tag...> --yes`: prints which tags were
 * removed, and which ComfyUI kept. As a derived command would, it removes
 * nothing without `--yes` and builds the client only once confirmed.
 */
export const removeAssetTags = <E, R, HE = never, HR = never>(
  client: Effect.Effect<ComfyClient.ComfyClient["Service"], E, R | Scope.Scope>,
  headers?: Effect.Effect<Headers.Headers, HE, HR>
): Subcommand<
  "remove-asset-tags",
  E | HE | Schema.SchemaError | RpcCli.ProcedureFailed | RpcCli.ConfirmationRequired,
  R | HR
> =>
  Command.make(
    "remove-asset-tags",
    {
      id: assetId,
      tags: changedTags,
      yes: Flag.Boolean("yes").pipe(
        Flag.withDescription("Go ahead with the change; without it nothing is sent."),
        Flag.withDefault(false)
      )
    },
    Effect.fnUntraced(function* ({ id, tags, yes }) {
      if (!yes) {
        return yield* new RpcCli.ConfirmationRequired({ command: "remove-asset-tags" })
      }
      const call = Effect.scoped(
        Effect.gen(function* () {
          const comfy = yield* client
          return yield* comfy("RemoveAssetTags", { id, tags }).pipe(
            Effect.catch((error) => printDeclared(error, "RemoveAssetTags"))
          )
        })
      )
      const removed = yield* headers === undefined
        ? call
        : Effect.provideServiceEffect(call, RpcClient.CurrentHeaders, headers)
      return yield* Console.log(yield* Schema.encodeEffect(TagsRemovedJson)(removed))
    })
  ).pipe(Command.withDescription("Remove tags from an asset. Tags that ComfyUI protects stay."))
