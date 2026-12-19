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

// Each node's lists of output items, leaving out `animated`, a flag.
const outputLists = (outputs: Readonly<Record<string, unknown>>) =>
  Array.flatMap(Record.toEntries(outputs), ([nodeId, nodeOutputs]) =>
    Option.match(decodeObject(nodeOutputs), {
      onNone: () => [],
      onSome: (lists) =>
        Array.filterMap(Record.toEntries(lists), ([mediaType, items]) =>
          mediaType !== "animated" && Array.isArray(items)
            ? Result.succeed({ nodeId, mediaType, items })
            : Result.failVoid
        )
    })
  )

/**
 * `get_outputs_summary` and `count_previewable_outputs`: how many output items
 * there are, how many the editor can show, and the one it shows: a saved
 * visual output first, then any visual one, then a saved text file, then
 * text. A text item that is not an object is text whatever it holds, as
 * Python's `str()` writes it, cut to 1024 characters.
 */
export const outputsSummary = (outputs: Readonly<Record<string, unknown>>) => {
  let count = 0
  let previewable = 0
  let output: Option.Option<Readonly<Record<string, unknown>>> = Option.none()
  let visual: Option.Option<Readonly<Record<string, unknown>>> = Option.none()
  let textFile: Option.Option<Readonly<Record<string, unknown>>> = Option.none()
  let text: Option.Option<Readonly<Record<string, unknown>>> = Option.none()
  for (const { items, mediaType, nodeId } of outputLists(outputs)) {
    for (const raw of items) {
      const item = outputItem(raw)
      if (Option.isNone(item)) {
        if (mediaType === "text" && Option.isNone(output) && Option.isNone(text)) {
          const characters = Array.fromIterable(Python.str(raw))
          text = Option.some({
            content: Array.join(Array.take(characters, 1024), ""),
            ...(characters.length > 1024 ? { truncated: true } : {}),
            nodeId,
            mediaType
          })
        }
        continue
      }
      count += 1
      if (!isPreviewable(mediaType, item.value)) {
        continue
      }
      previewable += 1
      if (Option.isSome(output)) {
        continue
      }
      const enriched = { ...item.value, nodeId, ...(Record.has(item.value, "mediaType") ? {} : { mediaType }) }
      if (isTextPreview(mediaType, item.value)) {
        textFile = Option.orElse(textFile, () => Option.some(enriched))
      } else if (Option.exists(Record.get(item.value, "type"), (type) => type === "output")) {
        output = Option.some(enriched)
      } else {
        visual = Option.orElse(visual, () => Option.some(enriched))
      }
    }
  }
  const preview = Option.firstSomeOf([output, visual, textFile, text])
  return { count, previewable, preview: Option.getOrUndefined(preview) }
}
