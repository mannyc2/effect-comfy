/** The node classes and the model files ComfyUI lists, with the files uploaded since. */
import { Array, Effect, HashSet, Option, Record, Ref, Result, String } from "effect"
import * as AssetStore from "./assetStore.ts"
import * as Python from "./python.ts"
import { objectInfo } from "../Samples.ts"
import { guessType } from "./answers.ts"
import { modelFolders, modelMetadata } from "./fixtures.ts"
import { inputFolder, pathOf } from "./folders.ts"
import { decodeObject } from "./nodes.ts"
import { FakeState, type State } from "./state.ts"

// The extensions Python's `mimetypes` takes for an image's from its own
// table (`guess_type` with `strict=False`, in Python 3.12, with no system
// `mime.types`), with `webp`, which ComfyUI's `extension_mimetypes_cache`
// starts with.
const imageExtensions = HashSet.fromIterable(
  String.split(
    "avif bmp gif heic heif ico ief jpe jpeg jpg pbm pct pgm pic pict png pnm ppm ras rgb svg tif tiff webp xbm xpm xwd",
    " "
  )
)

const extensionOf = (name: string): string =>
  String.includes(name, ".") ? String.toLowerCase(Option.getOrElse(Array.last(String.split(name, ".")), () => "")) : ""

// The choices of `LoadImage`, which ComfyUI lists each time it lists the
// node classes: the files in the input folder itself, not in a folder below
// it, that `filter_files_content_types` takes for images, by the text after
// their last `.`, sorted as Python sorts text.
const inputImages = (stored: Readonly<Record<string, Uint8Array>>): ReadonlyArray<string> => {
  const folder = `${pathOf(inputFolder)}/`
  const names = Array.filterMap(Record.keys(stored), (path) => {
    const name = String.slice(path, folder.length)
    return String.startsWith(path, folder) &&
      !String.includes(name, "/") &&
      HashSet.has(imageExtensions, extensionOf(name))
      ? Result.succeed(name)
      : Result.failVoid
  })
  return Array.sort(names, Python.strOrder)
}

// The uploads an input offers, by the flag that has the editor upload to it:
// what kind of file ComfyUI's own loaders list for each.
const uploadFlags: Readonly<Record<string, (name: string) => boolean>> = {
  image_upload: (name) => HashSet.has(imageExtensions, extensionOf(name)),
  audio_upload: (name) => Option.exists(guessType(name), (type) => /^(audio|video)\//u.test(type)),
  video_upload: (name) => Option.exists(guessType(name), (type) => String.startsWith(type, "video/")),
  file_upload: (name) => /\.(gltf|glb|obj|fbx|stl|spz|splat|ply|ksplat)$/iu.test(name)
}

// An input's definition with the files in `uploads` it would list by now: one
// that uploads to the input folder, whose choices are its type (`[choices,
// options]`) or its `options` (`["COMBO", { options }]`).
const offering = (uploads: ReadonlyArray<string>, raw: unknown): unknown => {
  if (!Array.isArray(raw)) {
    return raw
  }
  const [type, settings] = raw
  const fields = Option.getOrElse(decodeObject(settings), () => ({}))
  const takes = Array.findFirst(Record.toEntries(uploadFlags), ([name, isKind]) =>
    Option.contains(Record.get(fields, name), true) ? Option.some(isKind) : Option.none()
  )
  const folder = Option.getOrElse(Record.get(fields, "image_folder"), () => "input")
  if (Option.isNone(takes) || folder !== "input") {
    return raw
  }
  const isKind = takes.value
  const more = (choices: ReadonlyArray<unknown>) => [
    ...choices,
    ...Array.filter(uploads, (name) => isKind(name) && !Array.contains(choices, name))
  ]
  if (Array.isArray(type)) {
    return [more(type), settings]
  }
  const options = Record.get(fields, "options")
  return Option.isSome(options) && Array.isArray(options.value)
    ? [type, { ...fields, options: more(options.value) }]
    : raw
}

// The given node classes as they list the uploads in the input folder: those
// in it, and the 3D models, which the editor puts in its `3d`.
const withUploads = Effect.fnUntraced(function* (state: State, classes: Readonly<Record<string, unknown>>) {
  const stored = yield* Ref.get(state.images)
  const folder = `${pathOf(inputFolder)}/`
  const uploads = Array.filterMap(yield* Ref.get(state.uploaded), (path) => {
    const name = String.slice(path, folder.length)
    return String.startsWith(path, folder) &&
      Record.has(stored, path) &&
      (!String.includes(name, "/") || String.startsWith(name, "3d/"))
      ? Result.succeed(name)
      : Result.failVoid
  })
  if (!Array.isReadonlyArrayNonEmpty(uploads)) {
    return classes
  }
  return Record.map(classes, (definition) =>
    Option.getOrElse(
      Option.flatMap(decodeObject(definition), (fields) =>
        Option.map(
          Option.flatMap(Record.get(fields, "input"), (input) => decodeObject(input)),
          (input) => ({
            ...fields,
            input: Record.map(input, (group) =>
              Option.match(decodeObject(group), {
                onNone: () => group,
                onSome: (inputs) => Record.map(inputs, (raw) => offering(uploads, raw))
              })
            )
          })
        )
      ),
      () => definition
    )
  )
})

/**
 * The node classes as `GET /object_info` sends them: those the options give,
 * with the files uploaded, or else the samples', with `LoadImage` offering the
 * images in the input folder now, as ComfyUI calls `LoadImage.INPUT_TYPES` on
 * each request.
 */
export const nodeClasses = Effect.gen(function* () {
  const state = yield* FakeState
  if (state.options.objectInfo !== undefined) {
    return yield* withUploads(state, state.options.objectInfo)
  }
  const choices = inputImages(yield* Ref.get(state.images))
  return Option.match(
    Option.flatMap(Record.get(objectInfo, "LoadImage"), (definition) => decodeObject(definition)),
    {
      onNone: () => objectInfo,
      onSome: (fields) => ({
        ...objectInfo,
        LoadImage: { ...fields, input: { required: { image: [choices, { image_upload: true }] } } }
      })
    }
  )
})

/** Those uploaded through the Assets API are listed after the others. */
export const models = Effect.gen(function* () {
  const { images, options } = yield* FakeState
  const paths = Record.keys(yield* Ref.get(images))
  return Record.map(options.models ?? modelFolders, (files, folder) => [
    ...files,
    ...Array.getSomes(Array.map(paths, (path) => AssetStore.modelIn(folder, path)))
  ])
})

/** ComfyUI names an embedding without its extension, as a prompt does. */
export const embeddings = Effect.map(models, (folders) =>
  Array.map(
    Option.getOrElse(Record.get(folders, "embeddings"), () => []),
    (file) => Python.splitext(file)[0]
  )
)

export const metadataByFolder = Effect.map(FakeState, (state) => state.options.modelMetadata ?? modelMetadata)

/**
 * ComfyUI's `folder_paths.map_legacy`, which `/view_metadata` applies and
 * `/models/{folder}` does not.
 */
export const legacyFolders: Readonly<Record<string, string>> = { unet: "diffusion_models", clip: "text_encoders" }
