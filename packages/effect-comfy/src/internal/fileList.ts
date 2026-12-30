/**
 * Which choice lists hold the server's files. ComfyUI's `/object_info` does not
 * say, so this goes by the names in them. Codegen writes such a list as any
 * string, and the checks of a workflow name its misses as files, by this one
 * rule: a name the generated code takes must not fail a check as a fixed choice.
 */
import { Array, Option, Predicate, String } from "effect"
import type { Choice, InputSpec } from "../workflow/NodeSpec.ts"

type Combo = Extract<InputSpec, { readonly _tag: "Combo" }>

/**
 * What a list of choices names: model files, files of the input folder that
 * the editor can upload (`LoadImage`'s images), or neither.
 */
export type Files = "model" | "upload" | undefined

/**
 * Whether a choice is a file's name: it ends in an extension of two or more
 * characters that starts with a letter (`.pt`, `.safetensors`, `.png`), in a
 * folder or not. Sampler and scheduler names do not, nor do versions (`v1.5`,
 * `SD1.x`, `2.0`). A slash alone says nothing: ComfyUI's own fixed lists hold
 * choices such as `hed/pidi/scribble/ted` and
 * `pro mode / 5s duration / kling-v2-5-turbo`.
 */
export const looksLikeFile = (choice: Choice): boolean =>
  Predicate.isString(choice) && /\.[A-Za-z][A-Za-z0-9]{1,11}$/.test(choice)

/**
 * Whether an input names a file of the input folder, which its class looks for
 * itself (`VALIDATE_INPUTS`) in place of ComfyUI's check that the value is
 * among the choices.
 */
export const isInputFile = (combo: Combo): boolean => combo.upload !== undefined || combo.unlisted === "inputFile"

// An annotation ComfyUI reads at the end of an input file's name, naming the
// folder it is in (`folder_paths.annotated_filepath`).
const annotations = [" [input]", " [output]", " [temp]"]

// The sounds and films that Python has no type for where the system gives it no list of them (`python:3.12-slim`).
// ComfyUI lists an input file by its type (`filter_files_content_types`), so it leaves these out there.
const untyped = /\.(flac|m4a|ogg|wma|flv|m4v|mkv)$/i

/**
 * Whether ComfyUI may take a value of an `isInputFile` input that is not among
 * its choices: the list holds the files at the top of the input folder, so a
 * file in a folder under it (`pasted/image.png`), or annotated as being in the
 * output or temp folder (`ComfyUI_00001_.png [output]`), may be there. So may one
 * of a kind that the server does not list.
 */
export const mayExist = (value: unknown, options: ReadonlyArray<Choice>): boolean =>
  Predicate.isString(value) &&
  (String.includes(value, "/") ||
    String.includes(value, "\\") ||
    Option.exists(
      String.match(value, untyped),
      ([ending]) => !Array.some(options, (option) => Predicate.isString(option) && String.endsWith(option, ending))
    ) ||
    (String.endsWith(value, " [input]")
      ? Array.contains(options, String.slice(value, 0, -" [input]".length))
      : Array.some(annotations, (annotation) => String.endsWith(value, annotation))))

/**
 * Whether an `isInputFile` input's value may be a file uploaded after its list was read: it is a file's name at the
 * top of the input folder, since `mayExist` takes any other. An extension may begin with a digit here, as a phone's
 * `.3gp` does: no version is among the files of that folder, which `looksLikeFile` has to tell from one.
 */
export const mayBeNew = (value: Choice): boolean =>
  Predicate.isString(value) && /\.[A-Za-z0-9]{2,12}( \[input\])?$/.test(value)

/**
 * What a choice input lists. It is files when it is of the input folder, when
 * `NodeSpec` knows its class to list them (`files`), when it is empty, or when a
 * choice looks like a file's name. A list of folders cannot be told from a
 * fixed list, and counts as one.
 */
export const filesOf = (combo: Combo): Files =>
  isInputFile(combo)
    ? "upload"
    : combo.files === true ||
        !Array.isReadonlyArrayNonEmpty(combo.options) ||
        Array.some(combo.options, (choice) => looksLikeFile(choice))
      ? "model"
      : undefined
