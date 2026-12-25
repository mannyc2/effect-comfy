/**
 * Which choice lists hold the server's files. ComfyUI's `/object_info` does not
 * say, so this goes by the names in them. Codegen writes such a list as any
 * string, and the checks of a workflow name its misses as files, by this one
 * rule: a name the generated code takes must not fail a check as a fixed choice.
 */
import { Array, Option, Predicate, Record, String } from "effect"
import type { Choice, InputSlot, InputSpec } from "../workflow/NodeSpec.ts"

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

// Loads a file of the input folder as `LoadImage` does, though its definition
// has no upload option.
const loadsInputFile: Readonly<Record<string, string>> = { LoadLatent: "latent" }

/**
 * Whether an input of `classType` names a file of the input folder, which the
 * class looks for itself (`VALIDATE_INPUTS`) in place of ComfyUI's check that
 * the value is among the choices.
 */
export const isInputFile = (classType: string, { name, spec }: Pick<InputSlot, "name" | "spec">): boolean =>
  Predicate.isTagged(spec, "Combo") &&
  (spec.upload !== undefined || Option.contains(Record.get(loadsInputFile, classType), name))

// An annotation ComfyUI reads at the end of an input file's name, naming the
// folder it is in (`folder_paths.annotated_filepath`).
const annotations = [" [input]", " [output]", " [temp]"]

/**
 * Whether ComfyUI may take a value of an `isInputFile` input that is not among
 * its choices: the list holds the files at the top of the input folder, so a
 * file in a folder under it (`pasted/image.png`), or annotated as being in the
 * output or temp folder (`ComfyUI_00001_.png [output]`), may be there.
 */
export const mayExist = (value: unknown, options: ReadonlyArray<Choice>): boolean =>
  Predicate.isString(value) &&
  (String.includes(value, "/") ||
    String.includes(value, "\\") ||
    (String.endsWith(value, " [input]")
      ? Array.contains(options, String.slice(value, 0, -" [input]".length))
      : Array.some(annotations, (annotation) => String.endsWith(value, annotation))))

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
