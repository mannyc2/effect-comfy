/**
 * Which choice lists hold the server's files. ComfyUI's `/object_info` does not
 * say, so this goes by the names in them. Codegen writes such a list as any
 * string, and the checks of a workflow name its misses as files, by this one
 * rule: a name the generated code takes must not fail a check as a fixed choice.
 * And which files such a list leaves out though ComfyUI takes them.
 */
import { Array, Predicate, String } from "effect"
import type { Choice, InputSpec } from "../workflow/NodeSpec.ts"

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
 * What a choice input lists. It is files when it has an upload option, when
 * `NodeSpec` knows its class to list them (`files`), when it is empty, or when a
 * choice looks like a file's name. A list of folders cannot be told from a
 * fixed list, and counts as one.
 */
export const filesOf = (combo: Extract<InputSpec, { readonly _tag: "Combo" }>): Files =>
  combo.upload !== undefined
    ? "upload"
    : combo.files === true ||
        !Array.isReadonlyArrayNonEmpty(combo.options) ||
        Array.some(combo.options, (choice) => looksLikeFile(choice))
      ? "model"
      : undefined

// An annotation ComfyUI reads at the end of an input file's name, naming the
// folder it is in (`folder_paths.annotated_filepath`).
const annotations = [" [input]", " [output]", " [temp]"]

/**
 * Whether ComfyUI may take a file that is not among the choices of an input the
 * editor uploads files for: the list holds the files at the top of the input
 * folder, and a node that loads one (`LoadImage`) checks that the file exists
 * instead, so a file in a folder under it, or annotated as being in the output
 * or temp folder, may be there.
 */
export const mayExist = (value: Choice, options: ReadonlyArray<Choice>): boolean =>
  Predicate.isString(value) &&
  (String.includes(value, "/") ||
    String.includes(value, "\\") ||
    (String.endsWith(value, " [input]")
      ? Array.contains(options, String.slice(value, 0, -" [input]".length))
      : Array.some(annotations, (annotation) => String.endsWith(value, annotation))))
