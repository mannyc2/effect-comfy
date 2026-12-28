/**
 * The values ComfyUI operations take and return: the vocabulary `ComfyRpcs`
 * is written in, with the errors in `ComfyError`.
 *
 * Field names follow ComfyUI where a value is ComfyUI's own document passed
 * through (`SystemStats`, node outputs), and camelCase where
 * the contract shapes the value itself.
 *
 * @since 0.0.0
 */
import { Array, Effect, Option, Predicate, Record, Result, Schema, Stream, String } from "effect"
import { Url, UrlParams } from "effect/http"
import { checkedByHandler } from "./internal/jsonValue.ts"
import { secureRandom } from "./internal/random.ts"
import { ApiWorkflow } from "./workflow/ApiWorkflow.ts"
import { Workflow } from "./workflow/Workflow.ts"

// -----------------------------------------------------------------------------
// Identifiers
// -----------------------------------------------------------------------------

/**
 * The id ComfyUI gives a queued prompt. Branded, so a node id or a file name
 * cannot be passed where a prompt id is expected.
 *
 * @since 0.0.0
 * @category identifiers
 */
export const PromptId = Schema.String.pipe(Schema.brand("PromptId"))

/**
 * @since 0.0.0
 * @category identifiers
 */
export type PromptId = typeof PromptId.Type

/**
 * A prompt id as ComfyUI accepts it from a client: a UUID in lowercase,
 * hyphenated form, of any version or variant, as ComfyUI's `validate_job_id`
 * checks it (`str(uuid.UUID(id)) == id`). Choosing it before sending makes
 * queueing safe to retry, since a lost answer can be checked against the
 * queue and history by id. `randomPromptId` makes one.
 *
 * @since 0.0.0
 * @category identifiers
 */
export const NewPromptId = Schema.String.check(
  Schema.isGUID(),
  Schema.isLowercased({ message: "a prompt id must be a lowercase UUID" })
).pipe(Schema.brand("PromptId"))

/**
 * A new prompt id: a random version 4 UUID, from the provided `SecureRandom`
 * or else the runtime's Web Crypto. Pass it to `Run` or `QueuePrompt` to know the id
 * before the prompt is queued, such as to watch it from elsewhere.
 *
 * **Example** (Making a prompt id ComfyUI accepts)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { ComfySchema } from "effect-comfy"
 *
 * const promptId = Effect.runSync(ComfySchema.randomPromptId)
 *
 * Schema.is(ComfySchema.NewPromptId)(promptId) // => true
 * ```
 *
 * @since 0.0.0
 * @category identifiers
 */
export const randomPromptId: Effect.Effect<PromptId> = Effect.flatMap(secureRandom, (random) =>
  Effect.map(random.uuidV4(), (uuid) => NewPromptId.make(uuid))
)

// A relative path whose parts are names: no empty part, no `.` or `..`, no
// backslash. ComfyUI refuses paths outside the user's folder too, but this
// makes the mistake ours and typed.
const isRelativePath = Schema.makeFilter<string>(
  (path) =>
    (!String.includes(path, "\\") &&
      Array.every(String.split(path, "/"), (part) => part !== "" && part !== "." && part !== "..")) ||
    "a relative path such as portraits/fox.json, without empty, . or .. parts"
)

// The files the editor lists as workflows: `.json`, not hidden. It keeps its
// own files, such as its bookmarks in `.index.json`, hidden in the same folder.
const isWorkflowFile = Schema.makeFilter<string>(
  (path) =>
    (String.endsWith(path, ".json") && !Array.some(String.split(path, "/"), (part) => String.startsWith(part, "."))) ||
    "a .json file, with no part starting with ."
)

/**
 * A saved workflow's path, relative to the `workflows` folder of the user's
 * data, such as `portraits/fox.json`: a `.json` file, as the editor saves
 * them, and not hidden, so the editor's own files are out of reach. Branded,
 * so a path reaches ComfyUI only once it has been checked.
 *
 * As with every Effect schema, `WorkflowPath.make("portraits/fox.json")`
 * throws on a path that fails the checks, so keep it for paths written in
 * the code. Check a path from elsewhere with `WorkflowPath.makeEffect`, which
 * fails with the issue, `WorkflowPath.makeOption`, or
 * `Schema.decodeUnknownEffect(WorkflowPath)`.
 *
 * @since 0.0.0
 * @category identifiers
 */
export const WorkflowPath = Schema.String.check(isRelativePath, isWorkflowFile).pipe(Schema.brand("WorkflowPath"))

/**
 * @since 0.0.0
 * @category identifiers
 */
export type WorkflowPath = typeof WorkflowPath.Type

/**
 * A name in the template gallery: a workflow's, or a custom node's. Branded
 * like `WorkflowPath`.
 *
 * @since 0.0.0
 * @category identifiers
 */
export const GalleryName = Schema.String.check(isRelativePath).pipe(Schema.brand("GalleryName"))

/**
 * @since 0.0.0
 * @category identifiers
 */
export type GalleryName = typeof GalleryName.Type

/**
 * The id ComfyUI gives an asset's record: a UUID in lowercase. Branded, so a
 * prompt id or a hash cannot be passed where an asset id is expected. With the
 * Assets API on (`--enable-assets`), ComfyUI also puts it, as `id`, on every
 * output file in `executed` messages, history and jobs.
 *
 * @since 0.0.5
 * @category identifiers
 */
export const AssetId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, {
    expected: "a lowercase UUID"
  })
).pipe(Schema.brand("AssetId"))

/**
 * @since 0.0.5
 * @category identifiers
 */
export type AssetId = typeof AssetId.Type

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * A compute device as reported by `GET /api/system_stats`.
 *
 * @since 0.0.0
 * @category models
 */
export const Device = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  index: Schema.optional(Schema.NullOr(Schema.Finite)),
  vram_total: Schema.Finite,
  vram_free: Schema.Finite
})

/**
 * The body of `GET /api/system_stats`, keeping ComfyUI's field names.
 *
 * @since 0.0.0
 * @category models
 */
export const SystemStats = Schema.Struct({
  system: Schema.Struct({
    os: Schema.String,
    python_version: Schema.String,
    comfyui_version: Schema.optional(Schema.String),
    pytorch_version: Schema.optional(Schema.String),
    ram_total: Schema.optional(Schema.Finite),
    ram_free: Schema.optional(Schema.Finite)
  }),
  devices: Schema.Array(Device)
})

/**
 * @since 0.0.0
 * @category models
 */
export type SystemStats = typeof SystemStats.Type

/**
 * The metadata a `.safetensors` model file carries in its header, under
 * `__metadata__`, as `GET /api/view_metadata/{folder}` sends it: the training
 * tool's notes (kohya's `ss_*` keys, such as `ss_base_model_version` and
 * `ss_tag_frequency`), a model spec's `modelspec.*` keys, trigger words, and
 * whatever else its writer chose. The format holds strings only, so a nested
 * value, such as a tag count, is JSON in a string.
 *
 * @since 0.0.4
 * @category models
 */
export const ModelMetadata = Schema.Record(Schema.String, Schema.String)

/**
 * @since 0.0.4
 * @category models
 */
export type ModelMetadata = typeof ModelMetadata.Type

/**
 * The server's feature flags, as `GET /api/features` sends them: what it
 * supports, for a client to adapt to. Of ComfyUI 0.46.4's flags, these are
 * read with their types:
 *
 * - `supports_preview_metadata`: it sends a preview with the prompt and node
 *   it belongs to, to a client that asks for that, as `ComfyConnection` does.
 * - `max_upload_size`: the largest upload it takes, in bytes
 *   (`--max-upload-size`).
 * - `node_replacements`: it lists the classes it replaces
 *   (`GetNodeReplacements`) and replaces them in the prompts it is sent.
 * - `assets`: its Assets API is enabled (`--enable-assets`).
 *
 * Every other flag is kept under ComfyUI's name, as sent: those its
 * frontend reads (`show_signin_button`, `extension`, ...), those set with
 * `--feature-flag` (a string, unless ComfyUI knows the flag's type), and
 * those custom nodes set. A flag above sent with a value of another type is
 * left out. ComfyUI answers a WebSocket's `feature_flags` message with the
 * same flags, less those `--comfy-api-base` adds for a staging server.
 *
 * @since 0.0.4
 * @category models
 */
export const ServerFeatures = Schema.StructWithRest(
  Schema.Struct({
    supports_preview_metadata: Schema.optional(Schema.Boolean),
    max_upload_size: Schema.optional(Schema.Finite),
    node_replacements: Schema.optional(Schema.Boolean),
    assets: Schema.optional(Schema.Boolean)
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)

/**
 * @since 0.0.4
 * @category models
 */
export type ServerFeatures = typeof ServerFeatures.Type

/**
 * What a replacement gives one input of the new node:
 *
 * - `FromOld`: the value or link the old node's `oldInput` had, when it had
 *   one.
 * - `SetValue`: `value`.
 *
 * @since 0.0.4
 * @category models
 */
export const InputMapping = Schema.TaggedUnion({
  FromOld: { input: Schema.String, oldInput: Schema.String },
  SetValue: { input: Schema.String, value: Schema.Unknown }
})

/**
 * @since 0.0.4
 * @category models
 */
export type InputMapping = typeof InputMapping.Type

/**
 * Which output of the new node takes the links from output `oldIndex` of the
 * old one.
 *
 * @since 0.0.4
 * @category models
 */
export const OutputMapping = Schema.Struct({ oldIndex: Schema.Int, newIndex: Schema.Int })

/**
 * @since 0.0.4
 * @category models
 */
export type OutputMapping = typeof OutputMapping.Type

/**
 * What ComfyUI says to use in place of a node class it renamed or retired
 * (ComfyUI's `NodeReplace`):
 *
 * - `newClass`: the class to use instead.
 * - `oldWidgets`: the old class's widget inputs, in the order an editor
 *   workflow's `widgets_values` holds their values, so that each value can be
 *   named.
 * - `inputs`: what the new node's inputs get. An input the list leaves out
 *   is left unset, whatever the old node had.
 * - `outputs`: where the links from the old node's outputs go. A link from an
 *   output the list leaves out keeps its index.
 *
 * Given a prompt that uses a class it lacks, ComfyUI applies the class's
 * first replacement, when it has the new class.
 *
 * @since 0.0.4
 * @category models
 */
export const NodeReplacement = Schema.Struct({
  newClass: Schema.String,
  oldWidgets: Schema.Array(Schema.String),
  inputs: Schema.Array(InputMapping),
  outputs: Schema.Array(OutputMapping)
})

/**
 * @since 0.0.4
 * @category models
 */
export type NodeReplacement = typeof NodeReplacement.Type

/**
 * The replacements `GET /api/node_replacements` lists, by the class each
 * replaces, in the order they were registered: ComfyUI's own, then those of
 * custom nodes.
 *
 * @since 0.0.4
 * @category models
 */
export const NodeReplacements = Schema.Record(Schema.String, Schema.Array(NodeReplacement))

/**
 * @since 0.0.4
 * @category models
 */
export type NodeReplacements = typeof NodeReplacements.Type

/**
 * One write to ComfyUI's console, as its log keeps it. `text` is what was
 * written, in the pieces it was written in: a logging call writes its line
 * at once, starting with its level in ANSI colors (`[INFO]`), while a
 * `print` writes its text and its newline apart, and a progress bar writes
 * a line that starts with `\r` each time it moves. `time` is when, in the
 * server's local time without a zone, as Python's `datetime.isoformat` writes
 * it (`2026-12-20T19:06:00.123456`).
 *
 * @since 0.0.4
 * @category models
 */
export const LogEntry = Schema.Struct({ time: Schema.String, text: Schema.String })

/**
 * @since 0.0.4
 * @category models
 */
export type LogEntry = typeof LogEntry.Type

/**
 * One of ComfyUI's file folders: where uploads go (`input`), where outputs
 * go (`output`), or scratch space (`temp`).
 *
 * @since 0.0.0
 * @category models
 */
export const FolderType = Schema.Literals(["input", "output", "temp"])

/**
 * @since 0.0.0
 * @category models
 */
export type FolderType = typeof FolderType.Type

/**
 * Where ComfyUI keeps a file: the folder type, a subfolder and a file name.
 * With ComfyUI's Assets API on (`--enable-assets`), an output file in
 * `executed` messages, history and jobs also carries `id`, the id of the asset
 * ComfyUI made for it; `id` is absent when assets are off and on uploads.
 *
 * `backend` is set by a pool (`effect-comfy/pool`), on every output and preview
 * its answers name: the backend that made the file. Each ComfyUI numbers its own
 * outputs, so two backends both make a `ComfyUI_00001_.png`, and only `backend`
 * tells them apart. Keep it with the rest of the ref: `GetImage` reads the file
 * from there. One ComfyUI sets none, and ignores it.
 *
 * A ref says where a file is, not which: ComfyUI gives the name to another once
 * its output folder was emptied, and that of a temp file once it started again.
 * An open page keeps the picture it has for an address, so one that shows a
 * host's files (`/images/:filename`) adds the run to it: `?v=${promptId}`,
 * which the host ignores.
 *
 * @since 0.0.0
 * @category models
 */
export const ImageRef = Schema.Struct({
  filename: Schema.String,
  subfolder: Schema.String,
  type: FolderType,
  id: Schema.optional(AssetId),
  backend: Schema.optional(Schema.String).annotate({
    description: "The backend of a pool that made the file, as the run's outputs name it; none for a single ComfyUI"
  })
})

/**
 * @since 0.0.0
 * @category models
 */
export type ImageRef = typeof ImageRef.Type

/**
 * A file in a chat message: which file, and what it holds.
 *
 * @since 0.0.5
 * @category models
 */
export const ChatFile = Schema.Struct({ ...ImageRef.fields, kind: Schema.Literals(["image", "audio", "video"]) })

/**
 * @since 0.0.5
 * @category models
 */
export type ChatFile = typeof ChatFile.Type

/**
 * One message of a chat that ComfyUI's `Chat` node keeps: the user's, or the
 * model's.
 *
 * A model asks for media with a tag in its text (`<image>a cat</image>`).
 * `replacements` says which files take the place of which part of `text`;
 * `start` and `end` count Unicode code points, as Python does, so an emoji
 * before them is one, not the two of a JavaScript string's index.
 * `replacements` is empty in a chat's history when ComfyUI's asset system is
 * off, as ComfyUI does not keep the files then. `mediaTags` lists the tags the
 * workflow gives its media.
 *
 * @since 0.0.5
 * @category models
 */
export const ChatMessage = Schema.Struct({
  messageId: Schema.String,
  kind: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  replacements: Schema.Array(
    Schema.Struct({ start: Schema.Finite, end: Schema.Finite, items: Schema.Array(ChatFile) })
  ),
  mediaTags: Schema.Array(Schema.String)
})

/**
 * @since 0.0.5
 * @category models
 */
export type ChatMessage = typeof ChatMessage.Type

/**
 * The value a file input, such as LoadImage's `image`, takes for a file on
 * the server: its path in its folder (`masks/cat.png`), followed by the
 * folder when that is not `input` (`ComfyUI_00001_.png [output]`), as
 * ComfyUI's `annotated_filepath` reads it. So a run's output can be the input
 * of the next run without being uploaded again.
 *
 * **Example** (Loading an uploaded file and a run's output)
 *
 * ```ts import.meta.vitest
 * import { ComfySchema } from "effect-comfy"
 *
 * ComfySchema.filePath({ filename: "cat.png", subfolder: "masks", type: "input" }) // => "masks/cat.png"
 * ComfySchema.filePath({ filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }) // => "ComfyUI_00001_.png [output]"
 * ```
 *
 * @since 0.0.4
 * @category utils
 */
export const filePath = (ref: ImageRef): string => {
  const path = ref.subfolder === "" ? ref.filename : `${ref.subfolder}/${ref.filename}`
  return ref.type === "input" ? path : `${path} [${ref.type}]`
}

// The annotations ComfyUI's `annotated_filepath` reads at the end of a name.
const annotations: ReadonlyArray<readonly [suffix: string, type: FolderType]> = [
  [" [input]", "input"],
  [" [output]", "output"],
  [" [temp]", "temp"]
]

// A ComfyUI on Windows writes paths with `\` and reads both. One on Linux
// takes it for a letter of a name, which no file ComfyUI names itself holds.
const separator = /[/\\]/

/**
 * The file that the value of a file input names, such as LoadImage's `image`:
 * the opposite of `filePath`. It is in the input folder unless the value ends
 * with another one.
 *
 * **Example** (Finding the file a workflow loads)
 *
 * ```ts import.meta.vitest
 * import { ComfySchema } from "effect-comfy"
 *
 * ComfySchema.fileRef("masks/cat.png") // => { filename: "cat.png", subfolder: "masks", type: "input" }
 * ComfySchema.fileRef("ComfyUI_00001_.png [output]") // => { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }
 * ```
 *
 * @since 0.0.5
 * @category utils
 */
export const fileRef = (value: string): ImageRef => {
  const [path, type] = Option.getOrElse(
    Array.findFirst(annotations, ([suffix, folder]) =>
      String.endsWith(value, suffix)
        ? Option.some([String.slice(value, 0, -suffix.length), folder] as const)
        : Option.none()
    ),
    () => [value, "input"] as const
  )
  const parts = String.split(path, separator)
  return { filename: Array.lastNonEmpty(parts), subfolder: Array.join(Array.initNonEmpty(parts), "/"), type }
}

/**
 * What ComfyUI's `GET /api/view?channel=` makes of an image, which it writes anew
 * as a PNG:
 *
 * - `"rgb"`: its colors, without alpha.
 * - `"a"`: its alpha, on black. Only an RGBA image has alpha to ComfyUI; any
 *   other comes out opaque.
 *
 * Left out, ComfyUI serves the file as it is. ComfyUI answers 500 for a file
 * Pillow cannot read as an image.
 *
 * @since 0.0.3
 * @category models
 */
export const ImageChannel = Schema.Literals(["rgb", "a"])

/**
 * @since 0.0.3
 * @category models
 */
export type ImageChannel = typeof ImageChannel.Type

/**
 * What a node shows in the UI after it runs, as ComfyUI reports it: each key
 * (`images`, `text`, `audio`, ...) maps to a list, and a file entry in one is
 * an `ImageRef`. ComfyUI makes a list of each value a node returns, but a
 * custom node can send its own `executed` message, and ComfyUI's `/api/jobs`
 * passes on what it holds, so a value may be anything JSON holds: read one
 * with `Array.isArray` first. `imagesOf` and `filesOf` read only lists.
 *
 * @since 0.0.0
 * @category models
 */
export const NodeOutput = Schema.Record(
  Schema.String,
  Schema.Union([
    Schema.Array(Schema.Unknown),
    Schema.String,
    Schema.Finite,
    Schema.Boolean,
    Schema.Null,
    Schema.Record(Schema.String, Schema.Unknown)
  ])
)

/**
 * @since 0.0.0
 * @category models
 */
export type NodeOutput = typeof NodeOutput.Type

/**
 * Every node's UI output from one prompt, by node id.
 *
 * @since 0.0.0
 * @category models
 */
export const Outputs = Schema.Record(Schema.String, NodeOutput)

/**
 * @since 0.0.0
 * @category models
 */
export type Outputs = typeof Outputs.Type

const decodeOutputImage = Schema.decodeUnknownOption(
  Schema.Struct({
    filename: Schema.String,
    subfolder: Schema.String,
    type: FolderType,
    id: Schema.optional(Schema.Unknown),
    backend: Schema.optional(Schema.Unknown)
  })
)
const isAssetId = Schema.is(AssetId)

// The `ImageRef`s in one value of a node's output, when it is a list. Keeps a
// valid `AssetId` when ComfyUI attached one, and the `backend` a pool added; an
// `id` or `backend` of another kind, from a custom node, is left out rather
// than the file dropped.
const refsIn = (value: NodeOutput[string] | undefined): ReadonlyArray<ImageRef> =>
  Array.isArray(value)
    ? Array.getSomes(
        Array.map(value, (entry) =>
          Option.map(decodeOutputImage(entry), ({ backend, filename, id, subfolder, type }): ImageRef => ({
            filename,
            subfolder,
            type,
            ...(isAssetId(id) ? { id } : {}),
            ...(Predicate.isString(backend) ? { backend } : {})
          }))
        )
      )
    : []

/**
 * Which files `imagesOf` and `filesOf` give: those of one node (by id, such
 * as `Graph.nodeId` reads), and those in one folder (`output` for the files a
 * node saved, `temp` for previews). Left out, either gives all.
 *
 * @since 0.0.4
 * @category models
 */
export interface FileFilter {
  readonly nodeId?: string | undefined
  readonly type?: FolderType | undefined
}

// The outputs the filter's node gave, or every node's.
const outputsFor = (outputs: Outputs, filter: FileFilter | undefined): ReadonlyArray<NodeOutput> =>
  filter?.nodeId === undefined ? Record.values(outputs) : Option.toArray(Record.get(outputs, filter.nodeId))

const ofFolder = (refs: ReadonlyArray<ImageRef>, filter: FileFilter | undefined): ReadonlyArray<ImageRef> =>
  filter?.type === undefined ? refs : Array.filter(refs, (ref) => ref.type === filter.type)

/**
 * Every image in a prompt's outputs, in node order: the `images` entries
 * that are `ImageRef`s, of one node or folder when `filter` says so. Fetch
 * one with `GetImage`.
 *
 * **Example** (Finding the images among a prompt's outputs)
 *
 * ```ts import.meta.vitest
 * import { ComfySchema } from "effect-comfy"
 *
 * const outputs: ComfySchema.Outputs = {
 *   "9": { images: [{ filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }] },
 *   "12": { text: ["a cat in a hat"] }
 * }
 *
 * ComfySchema.imagesOf(outputs) // => [{ filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }]
 * ComfySchema.imagesOf(outputs, { nodeId: "12" }) // => []
 * ComfySchema.imagesOf(outputs, { type: "temp" }) // => []
 * ```
 *
 * @since 0.0.0
 * @category utils
 */
export const imagesOf = (outputs: Outputs, filter?: FileFilter): ReadonlyArray<ImageRef> =>
  ofFolder(
    Array.flatMap(outputsFor(outputs, filter), (output) => refsIn(output["images"])),
    filter
  )

/**
 * Every file in a prompt's outputs, in node order: the entries of any kind
 * that are `ImageRef`s. ComfyUI lists a video under `images` (with
 * `animated`), a sound under `audio` and a 3D model under `3d`;
 * VideoHelperSuite lists its videos under `gifs`. A file a node saved is in
 * the `output` folder, a preview (`PreviewImage`'s) in `temp`; `filter` keeps
 * those of one node or folder. Fetch one with `GetImage`.
 *
 * **Example** (Finding every file among a prompt's outputs)
 *
 * ```ts import.meta.vitest
 * import { ComfySchema } from "effect-comfy"
 *
 * const outputs: ComfySchema.Outputs = {
 *   "9": { images: [{ filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }] },
 *   "12": { audio: [{ filename: "ComfyUI_00001_.flac", subfolder: "audio", type: "output" }] },
 *   "15": { text: ["a cat in a hat"] }
 * }
 *
 * ComfySchema.filesOf(outputs).map((file) => file.filename) // => ["ComfyUI_00001_.png", "ComfyUI_00001_.flac"]
 * ComfySchema.filesOf(outputs, { nodeId: "12" }).map((file) => file.filename) // => ["ComfyUI_00001_.flac"]
 * ```
 *
 * @since 0.0.2
 * @category utils
 */
export const filesOf = (outputs: Outputs, filter?: FileFilter): ReadonlyArray<ImageRef> =>
  ofFolder(
    Array.flatMap(outputsFor(outputs, filter), (output) =>
      Array.flatMap(Record.values(output), (value) => refsIn(value))
    ),
    filter
  )

/**
 * One prompt in the queue: its id, and the number that orders it.
 *
 * @since 0.0.0
 * @category models
 */
export const QueueEntry = Schema.Struct({
  promptId: PromptId,
  queueNumber: Schema.Finite
})

/**
 * @since 0.0.0
 * @category models
 */
export type QueueEntry = typeof QueueEntry.Type

/**
 * What ComfyUI adds to a validation issue, or to the rejection of a whole
 * workflow: its `extra_info`. The keys it is known to send are read under
 * camelCase names:
 *
 * - `inputName`: the input the issue is about.
 * - `inputConfig`: that input's definition, as `GET /api/object_info` gives it
 *   (`["INT", { "min": 1 }]`), which `NodeSpec.inputSlot` reads. ComfyUI
 *   sends `null` for a choice list of over 20 entries, to keep long lists of
 *   model files out of its answer.
 * - `receivedValue`: the value the workflow gave the input.
 * - `exceptionType`, `exceptionMessage`, `traceback`: the Python exception a
 *   check raised. A `ComfyHost` drops `traceback`, which names server paths.
 * - `nodeId`, `classType`, `nodeTitle`: the node a rejection is about, such
 *   as the one whose class ComfyUI lacks (`missing_node_type`).
 *
 * Every other key is kept under the name ComfyUI or a custom node sent it
 * with, such as `linked_node` or `cycle_nodes`. A known key sent as `null`,
 * or with a value of another type, is left out (`inputConfig` and
 * `receivedValue` take any value).
 *
 * @since 0.0.4
 * @category models
 */
export const ExtraInfo = Schema.StructWithRest(
  Schema.Struct({
    inputName: Schema.optional(Schema.String),
    inputConfig: Schema.optional(Schema.Unknown),
    receivedValue: Schema.optional(Schema.Unknown),
    exceptionType: Schema.optional(Schema.String),
    exceptionMessage: Schema.optional(Schema.String),
    traceback: Schema.optional(Schema.Array(Schema.String)),
    nodeId: Schema.optional(Schema.String),
    classType: Schema.optional(Schema.String),
    nodeTitle: Schema.optional(Schema.String)
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)

/**
 * @since 0.0.4
 * @category models
 */
export type ExtraInfo = typeof ExtraInfo.Type

/**
 * One problem ComfyUI found when it validated a node. `type` is ComfyUI's
 * code for it (`required_input_missing`, `value_not_in_list`,
 * `value_smaller_than_min`, `custom_validation_failed`,
 * `exception_during_validation`, ...), `message` says what it is, and
 * `details` adds what ComfyUI knows, such as the input's name, the choices,
 * or the reason a node's own check gave, or is "".
 *
 * ComfyUI writes these itself, but a custom node or another server may send
 * something else: a field that is missing or of another type is read as "",
 * and `extraInfo` as `{}`.
 *
 * @since 0.0.4
 * @category models
 */
export const ValidationIssue = Schema.Struct({
  type: Schema.String,
  message: Schema.String,
  details: Schema.String,
  extraInfo: ExtraInfo
})

/**
 * @since 0.0.4
 * @category models
 */
export type ValidationIssue = typeof ValidationIssue.Type

/**
 * ComfyUI's report on one node that failed validation: its class, the output
 * nodes it kept from running (`dependentOutputs`), and its issues. ComfyUI
 * lists only the nodes with issues of their own, not those that merely
 * depend on one. Read leniently, as `ValidationIssue` is: a class that is
 * missing is "", and an entry of a list that cannot be read is left out.
 *
 * @since 0.0.4
 * @category models
 */
export const NodeError = Schema.Struct({
  classType: Schema.String,
  dependentOutputs: Schema.Array(Schema.String),
  errors: Schema.Array(ValidationIssue)
})

/**
 * @since 0.0.4
 * @category models
 */
export type NodeError = typeof NodeError.Type

/**
 * ComfyUI's validation report on a workflow: each node that failed, by node
 * id. `PromptValidationError` carries it, and `Queued` when ComfyUI left
 * outputs out. `ComfyError` reads it: `validationIssues`,
 * `missingInputFiles`, `invalidChoices`, `formatValidationError`.
 *
 * @since 0.0.4
 * @category models
 */
export const NodeErrors = Schema.Record(Schema.String, NodeError)

/**
 * @since 0.0.4
 * @category models
 */
export type NodeErrors = typeof NodeErrors.Type

/**
 * A workflow ComfyUI queued: its place in the queue, and what ComfyUI left
 * out. ComfyUI queues a workflow while any of its output nodes passes
 * validation, and runs only those; `nodeErrors`, there only when it left
 * some out, is its report on the nodes that failed, as
 * `PromptValidationError` has it.
 *
 * @since 0.0.2
 * @category models
 */
export const Queued = Schema.Struct({
  ...QueueEntry.fields,
  nodeErrors: Schema.optional(NodeErrors)
})

/**
 * @since 0.0.2
 * @category models
 */
export type Queued = typeof Queued.Type

/**
 * The queue: the running prompt (ComfyUI runs one at a time) and the pending
 * ones in the order they will run.
 *
 * @since 0.0.0
 * @category models
 */
export const Queue = Schema.Struct({
  running: Schema.Array(QueueEntry),
  pending: Schema.Array(QueueEntry)
})

/**
 * @since 0.0.0
 * @category models
 */
export type Queue = typeof Queue.Type

/**
 * What ComfyUI reports about a node that raised. `message` is the exception's
 * text, or its type when it has none.
 *
 * @since 0.0.0
 * @category models
 */
export const NodeFailure = Schema.Struct({
  nodeId: Schema.optional(Schema.String),
  classType: Schema.optional(Schema.String),
  exceptionType: Schema.optional(Schema.String),
  message: Schema.String
})

/**
 * @since 0.0.0
 * @category models
 */
export type NodeFailure = typeof NodeFailure.Type

// What the history holds for every prompt that finished, however it ended.
const finished = { promptId: PromptId, queueNumber: Schema.Finite, outputs: Outputs }

/**
 * A finished prompt from `GET /api/history`, by how it ended. `outputs` holds what
 * the nodes that ran produced, also when the prompt did not succeed.
 *
 * - `Succeeded`: every node ran.
 * - `Failed`: a node raised; the other fields are ComfyUI's report.
 * - `Interrupted`: the prompt was interrupted, at `nodeId` when ComfyUI says.
 *
 * @since 0.0.0
 * @category models
 */
export const HistoryEntry = Schema.TaggedUnion({
  Succeeded: finished,
  Failed: { ...finished, ...NodeFailure.fields },
  Interrupted: { ...finished, nodeId: Schema.optional(Schema.String) }
})

/**
 * @since 0.0.0
 * @category models
 */
export type HistoryEntry = typeof HistoryEntry.Type

/**
 * Status of a ComfyUI job reported by `GET /api/jobs` and `GET /api/jobs/{job_id}`:
 * queued, running, or how it ended. An interrupted prompt is `cancelled`.
 *
 * @since 0.0.3
 * @category models
 */
export const JobStatus = Schema.Literals(["pending", "in_progress", "completed", "failed", "cancelled"])

/**
 * @since 0.0.3
 * @category models
 */
export type JobStatus = typeof JobStatus.Type

/**
 * Sort field accepted by `GET /api/jobs?sort_by=`. ComfyUI sorts a job without
 * a creation time as created at 0, and one that has not both started and
 * ended as taking 0.
 *
 * @since 0.0.3
 * @category models
 */
export const JobSortBy = Schema.Literals(["created_at", "execution_duration"])

/**
 * @since 0.0.3
 * @category models
 */
export type JobSortBy = typeof JobSortBy.Type

/**
 * Sort direction accepted by `GET /api/jobs?sort_order=`.
 *
 * @since 0.0.3
 * @category models
 */
export const SortOrder = Schema.Literals(["asc", "desc"])

/**
 * @since 0.0.3
 * @category models
 */
export type SortOrder = typeof SortOrder.Type

/**
 * Why a job failed: the `execution_error` ComfyUI recorded for it. Through a
 * `ComfyHost` or `MultiHost`, `traceback` is omitted so server paths stay off
 * the wire.
 *
 * @since 0.0.3
 * @category models
 */
export const JobError = Schema.Struct({
  nodeId: Schema.String,
  classType: Schema.String,
  exceptionType: Schema.String,
  message: Schema.String,
  traceback: Schema.optional(Schema.Array(Schema.String))
})

/**
 * @since 0.0.3
 * @category models
 */
export type JobError = typeof JobError.Type

/**
 * The output ComfyUI's editor shows for a finished job (`preview_output` on
 * `GET /api/jobs` and `GET /api/jobs/{job_id}`). For a file output it carries
 * `filename`, `subfolder`, `type`, `nodeId`, `mediaType`, and (when
 * `--enable-assets` is on) `id`, the asset id, and behind a pool `backend`, as
 * an `ImageRef` does; for a text preview it carries `content`, `truncated`,
 * `nodeId`, and `mediaType`. Any other fields ComfyUI or a custom node attached
 * are kept as-is.
 *
 * @since 0.0.5
 * @category models
 */
export const JobPreviewOutput = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.optional(AssetId),
    filename: Schema.optional(Schema.String),
    subfolder: Schema.optional(Schema.String),
    type: Schema.optional(FolderType),
    backend: Schema.optional(Schema.String),
    nodeId: Schema.optional(Schema.String),
    mediaType: Schema.optional(Schema.String),
    content: Schema.optional(Schema.String),
    truncated: Schema.optional(Schema.Boolean)
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)

/**
 * @since 0.0.5
 * @category models
 */
export type JobPreviewOutput = typeof JobPreviewOutput.Type

/**
 * One job from `GET /api/jobs`. `queueNumber` is what ComfyUI calls the job's
 * `priority`: the number the prompt was queued under. `createTime` is set on
 * every prompt queued through `POST /api/prompt`, and the execution times once the
 * prompt has run. A job still queued or running has no outputs yet;
 * `previewOutput` is the output ComfyUI's editor shows for it, with the node it
 * came from (`nodeId`), its kind (`mediaType`), and its asset `id` when
 * ComfyUI's Assets API is on.
 *
 * @since 0.0.3
 * @category models
 */
export const JobEntry = Schema.Struct({
  id: PromptId,
  status: JobStatus,
  queueNumber: Schema.optional(Schema.Finite),
  createTime: Schema.optional(Schema.DateTimeUtc),
  executionStartTime: Schema.optional(Schema.DateTimeUtc),
  executionEndTime: Schema.optional(Schema.DateTimeUtc),
  workflowId: Schema.optional(Schema.String),
  outputsCount: Schema.optional(Schema.Int),
  previewableOutputsCount: Schema.optional(Schema.Int),
  previewOutput: Schema.optional(JobPreviewOutput),
  executionError: Schema.optional(JobError)
})

/**
 * @since 0.0.3
 * @category models
 */
export type JobEntry = typeof JobEntry.Type

/**
 * Where a page of `GET /api/jobs` sits among all the jobs that match:
 * `offset` jobs were skipped, `limit` is the most asked for (absent when none
 * was), and `hasMore` says whether jobs follow this page.
 *
 * @since 0.0.3
 * @category models
 */
export const JobsPagination = Schema.Struct({
  offset: Schema.Int,
  limit: Schema.optional(Schema.Int),
  total: Schema.Int,
  hasMore: Schema.Boolean
})

/**
 * @since 0.0.3
 * @category models
 */
export type JobsPagination = typeof JobsPagination.Type

/**
 * A page of jobs from `GET /api/jobs`.
 *
 * @since 0.0.3
 * @category models
 */
export const JobsPage = Schema.Struct({
  jobs: Schema.Array(JobEntry),
  pagination: JobsPagination
})

/**
 * @since 0.0.3
 * @category models
 */
export type JobsPage = typeof JobsPage.Type

/**
 * One job from `GET /api/jobs/{job_id}`. A finished job adds its outputs, the
 * history's `status` (`executionStatus`) and `meta` (`executionMeta`), and
 * what was queued (`workflow`: the API format `prompt` and its `extra_data`).
 *
 * @since 0.0.3
 * @category models
 */
export const JobDetail = Schema.Struct({
  ...JobEntry.fields,
  outputs: Schema.optional(Outputs),
  executionMeta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  executionStatus: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  workflow: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

/**
 * @since 0.0.3
 * @category models
 */
export type JobDetail = typeof JobDetail.Type

/**
 * Compact summary of one ComfyUI node class returned by `SearchNodes`.
 *
 * @since 0.0.3
 * @category models
 */
export const NodeSummary = Schema.Struct({
  name: Schema.String,
  displayName: Schema.String,
  category: Schema.String,
  description: Schema.optional(Schema.String),
  module: Schema.optional(Schema.String),
  outputNode: Schema.Boolean,
  inputs: Schema.Array(Schema.String),
  outputs: Schema.Array(Schema.String)
})

/**
 * @since 0.0.3
 * @category models
 */
export type NodeSummary = typeof NodeSummary.Type

/**
 * Result of `SearchNodes`: total matching classes and the returned page.
 *
 * @since 0.0.3
 * @category models
 */
export const NodeSearchResult = Schema.Struct({
  total: Schema.Int,
  nodes: Schema.Array(NodeSummary)
})

/**
 * @since 0.0.3
 * @category models
 */
export type NodeSearchResult = typeof NodeSearchResult.Type

/**
 * Execution state of one node reported by ComfyUI's `progress_state` event.
 *
 * @since 0.0.3
 * @category models
 */
export const NodeExecutionState = Schema.Literals(["pending", "running", "finished", "error"])

/**
 * @since 0.0.3
 * @category models
 */
export type NodeExecutionState = typeof NodeExecutionState.Type

/**
 * One node's progress in a `progress_state` WebSocket message, with its
 * subgraph parent, display and real node ids when ComfyUI has them. A message
 * lists every node of the prompt that has started, finished ones included.
 *
 * @since 0.0.3
 * @category models
 */
export const NodeProgress = Schema.Struct({
  nodeId: Schema.String,
  displayNodeId: Schema.optional(Schema.String),
  parentNodeId: Schema.optional(Schema.String),
  realNodeId: Schema.optional(Schema.String),
  state: NodeExecutionState,
  value: Schema.Finite,
  max: Schema.Finite
})

/**
 * @since 0.0.3
 * @category models
 */
export type NodeProgress = typeof NodeProgress.Type

/**
 * What happens to a prompt, from queueing to its outputs. `Run` and
 * `WatchPrompt` emit these and end with `Succeeded`, or fail with `RunFailed`
 * or `RunInterrupted`.
 *
 * - `Queued`: in the queue under `queueNumber`, with the `nodeErrors` of a workflow
 *   ComfyUI queued without some of its outputs (see `Queued`), and the `workflow`
 *   itself when `RunTemplate` queued it and was asked for it (`withWorkflow`).
 *   `outputs` are the ids of the output nodes that the call asked for, when it did
 *   not ask for all of them. `found` is true when ComfyUI had the prompt already, as
 *   for a `WatchPrompt`, or a `Run` with the id of an earlier one. What that prompt
 *   gives is then what it was first queued for, whatever this call asked for.
 * - `Started`: ComfyUI began running it. `found` (since 0.0.14) is true when the
 *   stream found it running, so that it began some time ago.
 * - `Cached`: these nodes' results came from the cache.
 * - `Executing`: this node is running.
 * - `Progress`: a node's progress bar, `value` of `max`.
 * - `ProgressState`: the state and progress of every node that has started
 *   (running, finished or failed; ComfyUI leaves out those still pending),
 *   with their subgraph relationships.
 * - `Preview`: a live preview image (only when asked for).
 * - `Executed`: this node produced UI output.
 * - `Succeeded`: the prompt finished; `outputs` is every node's UI output.
 *
 * @since 0.0.0
 * @category models
 */
export const RunEvent = Schema.TaggedUnion({
  Queued: {
    ...Queued.fields,
    workflow: Schema.optional(ApiWorkflow),
    outputs: Schema.optional(Schema.Array(Schema.String)),
    found: Schema.optional(Schema.Boolean)
  },
  Started: { promptId: PromptId, found: Schema.optional(Schema.Boolean) },
  Cached: { promptId: PromptId, nodes: Schema.Array(Schema.String) },
  Executing: { promptId: PromptId, nodeId: Schema.String },
  Progress: {
    promptId: PromptId,
    nodeId: Schema.NullOr(Schema.String),
    value: Schema.Finite,
    max: Schema.Finite
  },
  ProgressState: {
    promptId: PromptId,
    nodes: Schema.Record(Schema.String, NodeProgress)
  },
  Preview: {
    promptId: PromptId,
    nodeId: Schema.String,
    format: Schema.Literals(["jpeg", "png"]),
    image: Schema.Uint8Array
  },
  Executed: { promptId: PromptId, nodeId: Schema.String, output: NodeOutput },
  Succeeded: { promptId: PromptId, outputs: Outputs }
})

/**
 * @since 0.0.0
 * @category models
 */
export type RunEvent = typeof RunEvent.Type

/**
 * Runs a prompt's events to the end and returns its outputs, from the
 * `Succeeded` event that ends a `Run`, `RunTemplate` or `WatchPrompt`
 * stream. The stream's errors pass through; a stream that ends without
 * `Succeeded`, such as one cut short with `Stream.take`, is a defect.
 *
 * **Example** (Reading a run's events to its outputs)
 *
 * ```ts import.meta.vitest
 * import { Effect, Exit, Stream } from "effect"
 * import { ComfySchema } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const outputs: ComfySchema.Outputs = { "9": { text: ["a cat in a hat"] } }
 * const events = Stream.make(
 *   ComfySchema.RunEvent.cases.Started.make({ promptId }),
 *   ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs })
 * )
 *
 * Effect.runSync(ComfySchema.outputsOf(events)) // => outputs
 * Exit.hasDies(Effect.runSync(Effect.exit(ComfySchema.outputsOf(Stream.take(events, 1))))) // => true
 * ```
 *
 * @since 0.0.0
 * @category utils
 */
export const outputsOf = <E, R>(events: Stream.Stream<RunEvent, E, R>): Effect.Effect<Outputs, E, R> =>
  Effect.flatMap(Stream.runLast(Stream.filter(events, (event) => RunEvent.guards.Succeeded(event))), (last) =>
    Option.match(last, {
      onNone: () => Effect.die("The run ended without a Succeeded event"),
      onSome: (succeeded) => Effect.succeed(succeeded.outputs)
    })
  )

/**
 * A saved workflow. `modified` is when its file last changed.
 *
 * @since 0.0.0
 * @category models
 */
export const WorkflowEntry = Schema.Struct({
  path: WorkflowPath,
  size: Schema.optional(Schema.Finite),
  modified: Schema.optional(Schema.DateTimeUtc)
})

/**
 * @since 0.0.0
 * @category models
 */
export type WorkflowEntry = typeof WorkflowEntry.Type

/**
 * A workflow in ComfyUI's template gallery.
 *
 * - `Builtin`: one of ComfyUI's own templates, which come in groups such as
 *   "Basics", with what ComfyUI says of it: a title and description, `tags`
 *   such as "Image to Video", the `models` it is made for, the `size` of their
 *   files in bytes, and `usage`, a count of how much it is used. `apiNodes`
 *   marks one with ComfyUI's partner nodes, which run a company's paid API in
 *   place of the server. `mediaType` is that of its picture in the gallery.
 * - `Custom`: an example a custom node ships, by the node's `module`.
 *
 * @since 0.0.0
 * @category models
 */
export const GalleryEntry = Schema.TaggedUnion({
  Builtin: {
    name: GalleryName,
    group: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    mediaType: Schema.optional(Schema.String),
    tags: Schema.optional(Schema.Array(Schema.String)),
    models: Schema.optional(Schema.Array(Schema.String)),
    size: Schema.optional(Schema.Finite),
    usage: Schema.optional(Schema.Finite),
    apiNodes: Schema.optional(Schema.Boolean)
  },
  Custom: { name: GalleryName, module: GalleryName }
})

/**
 * @since 0.0.0
 * @category models
 */
export type GalleryEntry = typeof GalleryEntry.Type

/**
 * Where a template's workflow comes from.
 *
 * - `Inline`: a workflow the caller sends, in either format.
 * - `Saved`: a workflow saved in ComfyUI, by its path under `workflows`.
 * - `Gallery`: a workflow from ComfyUI's template gallery, by its name, and
 *   its `module` for one a custom node ships.
 *
 * A workflow in the editor's format is converted with
 * `EditorWorkflow.toApi`, and its settings come from the workflow when the
 * call gives none.
 *
 * @since 0.0.0
 * @category models
 */
export const TemplateSource = Schema.TaggedUnion({
  Inline: { workflow: checkedByHandler(Workflow) },
  Saved: { path: WorkflowPath },
  Gallery: { name: GalleryName, module: Schema.optional(GalleryName) }
})

/**
 * @since 0.0.0
 * @category models
 */
export type TemplateSource = typeof TemplateSource.Type

/**
 * A file to upload for an input that takes one, such as LoadImage's `image`.
 *
 * @since 0.0.0
 * @category models
 */
export const Upload = Schema.Struct({
  filename: Schema.String,
  bytes: Schema.Uint8Array
})

/**
 * @since 0.0.0
 * @category models
 */
export type Upload = typeof Upload.Type

// -----------------------------------------------------------------------------
// Assets
// -----------------------------------------------------------------------------

/**
 * The hash of an asset's bytes as ComfyUI writes it: `blake3:`, then the
 * BLAKE3 digest in 64 lowercase hex digits.
 *
 * **Example** (Checking a hash)
 *
 * ```ts import.meta.vitest
 * import { Schema, String } from "effect"
 * import { ComfySchema } from "effect-comfy"
 *
 * const isAssetHash = Schema.is(ComfySchema.AssetHash)
 *
 * isAssetHash(`blake3:${String.repeat("0", 64)}`) // => true
 * isAssetHash(`sha256:${String.repeat("0", 64)}`) // => false
 * ```
 *
 * @since 0.0.5
 * @category identifiers
 */
export const AssetHash = Schema.String.check(
  Schema.isPattern(/^blake3:[0-9a-f]{64}$/, { expected: "blake3: and 64 lowercase hex digits" })
).pipe(Schema.brand("AssetHash"))

/**
 * @since 0.0.5
 * @category identifiers
 */
export type AssetHash = typeof AssetHash.Type

/**
 * A label on an asset, as a caller gives one: ComfyUI trims tags and drops
 * empty ones, so one that it would change is refused here. Case counts.
 *
 * ComfyUI tags files by where they are (`input`, `output`, `temp`, `models`,
 * `model_type:checkpoints`), and keeps `missing` and `preview` to itself.
 *
 * @since 0.0.5
 * @category models
 */
export const AssetTag = Schema.String.check(Schema.isNonEmpty(), Schema.isTrimmed())

/**
 * @since 0.0.5
 * @category models
 */
export type AssetTag = typeof AssetTag.Type

/**
 * A record in ComfyUI's asset database: a file with a name, tags and the
 * caller's own metadata. Several records can share one file.
 *
 * - `hash` is left out until ComfyUI has hashed the file, which it does for an
 *   upload at once and for a run's output only later, or never when hashing is
 *   off.
 * - `loaderPath` is the file's path in its folder, the value a model loader
 *   takes: `flux/dev.safetensors` for a checkpoint. It does not say which
 *   folder, so for an input that loads an image, video or audio file, use
 *   `assetFile`. It is left out when no loader can find the file.
 * - `previewUrl` is a path on ComfyUI, such as `/api/view?type=output&...`,
 *   and `previewId` the asset it shows when that is another one.
 * - `userMetadata` is what a caller stored with it, and `metadata` what
 *   ComfyUI read from the file.
 * - `promptId` is the prompt whose run wrote the file.
 *
 * @since 0.0.5
 * @category models
 */
export const Asset = Schema.Struct({
  id: AssetId,
  name: Schema.String,
  hash: Schema.optional(AssetHash),
  loaderPath: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  isImmutable: Schema.Boolean,
  size: Schema.optional(Schema.Int),
  mimeType: Schema.optional(Schema.String),
  tags: Schema.Array(Schema.String),
  previewUrl: Schema.optional(Schema.String),
  previewId: Schema.optional(AssetId),
  userMetadata: Schema.Record(Schema.String, Schema.Unknown),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  promptId: Schema.optional(PromptId),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
  lastAccessedAt: Schema.optional(Schema.DateTimeUtc)
})

/**
 * @since 0.0.5
 * @category models
 */
export type Asset = typeof Asset.Type

/**
 * What `UploadAsset` and `CreateAssetFromHash` answer: the asset, and whether
 * ComfyUI made a new record for it. ComfyUI 0.48.0 always does, also for bytes
 * it already has.
 *
 * @since 0.0.5
 * @category models
 */
export const CreatedAsset = Schema.Struct({ ...Asset.fields, createdNew: Schema.Boolean })

/**
 * @since 0.0.5
 * @category models
 */
export type CreatedAsset = typeof CreatedAsset.Type

const decodeViewed = Schema.decodeUnknownOption(ImageRef)

// A preview's URL is a path; reading its query needs some server.
const previewBase = "http://comfyui.invalid"

/**
 * The file an asset stands for, when it is in ComfyUI's input, output or temp
 * folder: what `GetImage` fetches and, as `filePath` writes it, what a file
 * input such as LoadImage's `image` takes.
 *
 * It is read from `previewUrl`, the only field that says which folder the file
 * is in, so there is none for a model, a file ComfyUI shows by another asset
 * (`previewId`), or one it does not show (it shows images, videos, audio and
 * text, by MIME type). The `input` tag of an upload does not say it: ComfyUI
 * stores no bytes twice, so bytes it already had in its output folder stay
 * there, and the new asset is that file, with the tags the upload gave.
 *
 * **Example** (Loading an asset in a workflow)
 *
 * ```ts import.meta.vitest
 * import { Option } from "effect"
 * import { ComfySchema } from "effect-comfy"
 *
 * const file = ComfySchema.assetFile({ previewUrl: "/api/view?type=output&filename=cat.png&subfolder=pets" })
 *
 * Option.map(file, (ref) => ComfySchema.filePath(ref)) // => Option.some("pets/cat.png [output]")
 * ```
 *
 * @since 0.0.5
 * @category utils
 */
export const assetFile = (asset: Pick<Asset, "previewUrl" | "previewId">): Option.Option<ImageRef> => {
  const { previewId, previewUrl } = asset
  if (previewId !== undefined || previewUrl === undefined) {
    return Option.none()
  }
  const viewed = Option.filter(
    Result.getSuccess(Url.fromString(previewUrl, previewBase)),
    (url) => url.pathname === "/api/view"
  )
  return Option.flatMap(viewed, (url) => {
    const params = UrlParams.fromInput(url.searchParams)
    return decodeViewed({
      filename: Option.getOrUndefined(UrlParams.getFirst(params, "filename")),
      subfolder: Option.getOrElse(UrlParams.getFirst(params, "subfolder"), () => ""),
      type: Option.getOrUndefined(UrlParams.getFirst(params, "type"))
    })
  })
}

/**
 * What `ListAssets` sorts by.
 *
 * @since 0.0.5
 * @category models
 */
export const AssetSortBy = Schema.Literals(["name", "created_at", "updated_at", "size", "last_access_time"])

/**
 * @since 0.0.5
 * @category models
 */
export type AssetSortBy = typeof AssetSortBy.Type

/**
 * A page of assets. `total` counts every asset that matches, and `hasMore`
 * says whether assets follow this page. `nextCursor` is what `after` takes for
 * the next page: absent on the last page, when sorting by `last_access_time`,
 * and from a pool's page of several backends.
 *
 * @since 0.0.5
 * @category models
 */
export const AssetsPage = Schema.Struct({
  assets: Schema.Array(Asset),
  total: Schema.Int,
  hasMore: Schema.Boolean,
  nextCursor: Schema.optional(Schema.String)
})

/**
 * @since 0.0.5
 * @category models
 */
export type AssetsPage = typeof AssetsPage.Type

/**
 * A tag, and how many assets have it.
 *
 * @since 0.0.5
 * @category models
 */
export const TagCount = Schema.Struct({ name: Schema.String, count: Schema.Int })

/**
 * @since 0.0.5
 * @category models
 */
export type TagCount = typeof TagCount.Type

/**
 * What `ListAssetTags` sorts by: the most used first, or by name.
 *
 * @since 0.0.5
 * @category models
 */
export const TagSortBy = Schema.Literals(["count_desc", "name_asc"])

/**
 * @since 0.0.5
 * @category models
 */
export type TagSortBy = typeof TagSortBy.Type

/**
 * A page of tags. `total` counts every tag that matches.
 *
 * @since 0.0.5
 * @category models
 */
export const AssetTagsPage = Schema.Struct({
  tags: Schema.Array(TagCount),
  total: Schema.Int,
  hasMore: Schema.Boolean
})

/**
 * @since 0.0.5
 * @category models
 */
export type AssetTagsPage = typeof AssetTagsPage.Type

/**
 * What `AddAssetTags` did: the tags it added, those the asset had already, and
 * every tag the asset has now.
 *
 * @since 0.0.5
 * @category models
 */
export const AssetTagsAdded = Schema.Struct({
  added: Schema.Array(Schema.String),
  alreadyPresent: Schema.Array(Schema.String),
  totalTags: Schema.Array(Schema.String)
})

/**
 * @since 0.0.5
 * @category models
 */
export type AssetTagsAdded = typeof AssetTagsAdded.Type

/**
 * What `RemoveAssetTags` did: the tags it removed, those the asset did not
 * have, every tag the asset has now, and those it kept because its database
 * has them as ComfyUI's own (`protected`). ComfyUI 0.48.0 gives assets no such
 * tag but `missing`, which it refuses to remove; an older one gave more.
 *
 * @since 0.0.5
 * @category models
 */
export const AssetTagsRemoved = Schema.Struct({
  removed: Schema.Array(Schema.String),
  notPresent: Schema.Array(Schema.String),
  totalTags: Schema.Array(Schema.String),
  protected: Schema.Array(Schema.String)
})

/**
 * @since 0.0.5
 * @category models
 */
export type AssetTagsRemoved = typeof AssetTagsRemoved.Type
