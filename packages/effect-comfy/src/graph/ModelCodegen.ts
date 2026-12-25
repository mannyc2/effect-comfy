/**
 * Writes the model names a ComfyUI server has as a declaration file, which
 * `comfy models` saves for the editor to suggest them from.
 *
 * The file adds to `ModelNames`, which the types of a node class look its
 * loaders' names up in, by class and input. It holds no code, no file imports
 * it, and a program compiles the same without it.
 *
 * The names are the server's own answer for each input. ComfyUI does not say
 * which folder an input lists, so neither does the file, and what a custom
 * node's loader takes needs no table of folders. An input is written when its
 * choices are files, as `NodeCodegen` tells them from a fixed choice, so one
 * that lists none, or folders, gets no suggestions. Neither does one the editor
 * uploads files for, such as an input image, which is no model.
 *
 * @since 0.0.6
 */
import { Array, Predicate, Record } from "effect"
import { InputSpec, type InputSlot, type NodeSpec } from "../workflow/NodeSpec.ts"
import { declarationFile, type Member } from "./internal/declarationFile.ts"
import { type ComboSpec, fieldSlots, isFileList, literal, nodeSlots } from "./internal/nodeModule.ts"

/**
 * A declaration file, and the node classes it has names for.
 *
 * @since 0.0.6
 * @category models
 */
export interface Generated {
  readonly source: string
  readonly classTypes: ReadonlyArray<string>
}

// The names of a loader's files.
const fileNames = (combo: ComboSpec): ReadonlyArray<string> =>
  combo.upload === undefined && isFileList(combo)
    ? Array.dedupe(Array.filter(combo.options, (choice) => Predicate.isString(choice)))
    : []

// The inputs that list files, each with a union that has a name per line, or
// with the fields of a DynamicGroup's rows that do.
const inputNames = (slots: ReadonlyArray<InputSlot>): ReadonlyArray<Member> =>
  Array.filter(
    Array.map(slots, ({ name, spec }): Member => {
      if (InputSpec.guards.DynamicGroup(spec)) {
        return { name, type: inputNames(fieldSlots(spec)) }
      }
      const names = InputSpec.guards.Combo(spec) ? fileNames(spec) : []
      return {
        name,
        type: Array.join(
          Array.map(names, (file) => `\n  | ${literal(file)}`),
          ""
        )
      }
    }),
    ({ type }) => type.length > 0
  )

/**
 * Writes the model names in `specs`, the node classes of a server
 * (`NodeSpec.fromObjectInfo`), as a declaration file. Save it where the
 * project's `tsconfig.json` includes it, and out of version control: the names
 * are those of the files on one server, which may be private.
 *
 * **Example** (Writing the model names of a server)
 *
 * ```ts import.meta.vitest
 * import { Schema, String } from "effect"
 * import { ModelCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const { classTypes, source } = ModelCodegen.generate(specs)
 *
 * classTypes // => ["CheckpointLoaderSimple"]
 * String.includes(source, '| "sd_xl_base_1.0.safetensors"') // => true
 * ```
 *
 * @since 0.0.6
 * @category writing
 */
export const generate = (specs: Readonly<Record<string, NodeSpec>>): Generated => {
  const classes = Array.filter(
    Array.map(Record.values(specs), (spec) => ({ name: spec.classType, type: inputNames(nodeSlots(spec)) })),
    ({ type }) => type.length > 0
  )
  return {
    source: declarationFile({
      header: [
        "The model names of a ComfyUI server, written by `comfy models` for the editor",
        "to suggest. Everything compiles the same without this file. Do not commit it:",
        "the names are those of the files on that server."
      ],
      module: "effect-comfy/graph",
      name: "ModelNames",
      members: classes
    }),
    classTypes: Array.map(classes, ({ name }) => name)
  }
}
