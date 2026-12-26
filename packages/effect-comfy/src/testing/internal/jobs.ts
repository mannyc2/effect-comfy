/**
 * What ComfyUI's `comfy_execution/jobs.py` makes of a prompt's outputs, for
 * the fake ComfyUI's `/api/jobs`: which items count, which the editor can
 * show, and the one it shows.
 */
import { Array, HashSet, Option, Predicate, Record, Result, Schema, String } from "effect"
import * as Python from "./python.ts"

const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

const previewableMediaTypes = HashSet.make("images", "video", "audio", "3d", "text")
const threeDExtensions = [".obj", ".fbx", ".gltf", ".glb", ".usdz"]
const textExtensions = [".txt", ".md", ".json"]
const endsWithAny = (name: string, extensions: ReadonlyArray<string>) =>
  Array.some(extensions, (extension) => String.endsWith(String.toLowerCase(name), extension))
const stringAt = (item: Readonly<Record<string, unknown>>, key: string): string =>
  Option.getOrElse(
    Option.filter(Record.get(item, key), (value) => Predicate.isString(value)),
    () => ""
  )

/**
 * `normalize_output_item`: a 3D file named by a string becomes a file; an
 * object is an item as it is; any other string, `None`, or anything else is
 * no item.
 */
export const outputItem = (item: unknown): Option.Option<Readonly<Record<string, unknown>>> =>
  Predicate.isString(item)
    ? endsWithAny(item, threeDExtensions)
      ? Option.some({ filename: item, type: "output", subfolder: "", mediaType: "3d" })
      : Option.none()
    : decodeObject(item)

// `is_previewable` and `is_text_preview`.
const isPreviewable = (mediaType: string, item: Readonly<Record<string, unknown>>) => {
  const format = stringAt(item, "format")
  const filename = stringAt(item, "filename")
  return (
    HashSet.has(previewableMediaTypes, mediaType) ||
    String.startsWith(format, "video/") ||
    String.startsWith(format, "audio/") ||
    endsWithAny(filename, threeDExtensions) ||
    endsWithAny(filename, textExtensions)
  )
}
const isTextPreview = (mediaType: string, item: Readonly<Record<string, unknown>>) =>
  mediaType === "text" || endsWithAny(stringAt(item, "filename"), textExtensions)

// Every output of a prompt's nodes, leaving out `animated`, a flag.
const outputsOf = (outputs: Readonly<Record<string, unknown>>) =>
  Array.flatMap(Record.toEntries(outputs), ([nodeId, nodeOutputs]) =>
    Array.flatMap(Record.toEntries(Option.getOrElse(decodeObject(nodeOutputs), () => ({}))), ([mediaType, items]) =>
      mediaType !== "animated" && Array.isArray(items)
        ? Array.map(items, (output: unknown) => ({ nodeId, mediaType, output }))
        : []
    )
  )

// The most of a text that ComfyUI sends as a preview, in characters.
const MAX_TEXT = 1024

const textPreview = (output: unknown) => {
  const characters = Array.fromIterable(Python.str(output))
  const content = Array.join(Array.take(characters, MAX_TEXT), "")
  return characters.length > MAX_TEXT ? { content, truncated: true } : { content }
}

/**
 * `get_outputs_summary` and `count_previewable_outputs`: how many output items
 * there are, how many the editor can show, and the one it shows: a saved
 * visual output first, then any visual one, then a saved text file, then
 * text. A text item that is not an object is text whatever it holds, as
 * Python's `str()` writes it, cut to 1024 characters.
 */
export const outputsSummary = (outputs: Readonly<Record<string, unknown>>) => {
  const [items, others] = Array.partition(outputsOf(outputs), ({ mediaType, nodeId, output }) =>
    Result.fromOption(
      Option.map(outputItem(output), (item) => ({ nodeId, mediaType, item })),
      () => ({ nodeId, mediaType, output })
    )
  )
  const previewable = Array.filter(items, ({ item, mediaType }) => isPreviewable(mediaType, item))
  const [textFiles, visuals] = Array.partition(previewable, (each) =>
    isTextPreview(each.mediaType, each.item) ? Result.succeed(each) : Result.fail(each)
  )
  const file = Option.map(
    Option.firstSomeOf([
      Array.findFirst(visuals, ({ item }) => item["type"] === "output"),
      Array.head(visuals),
      Array.head(textFiles)
    ]),
    // An item that names its media type keeps it.
    ({ item, mediaType, nodeId }) => ({ mediaType, ...item, nodeId })
  )
  const text = Option.map(
    Array.findFirst(others, ({ mediaType }) => mediaType === "text"),
    ({ mediaType, nodeId, output }) => ({ ...textPreview(output), nodeId, mediaType })
  )
  return {
    count: items.length,
    previewable: previewable.length,
    preview: Option.getOrUndefined(Option.orElse(file, () => text))
  }
}
