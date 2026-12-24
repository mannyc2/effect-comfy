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
import { Array, Codegen, Option, Predicate, Record, Tuple } from "effect"
import { InputSpec, type InputSlot, type NodeSpec } from "../workflow/NodeSpec.ts"
import { type ComboSpec, fieldSlots, isFileList, literal, nodeSlots, propertyKey } from "./internal/nodeModule.ts"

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

const { code, docComment, indent, join } = Codegen

type Fragment = Codegen.Fragment

const property = (name: string, type: Fragment): Fragment => code`${propertyKey(name)}:${type}`

// ` { ... }` with a member per line, or nothing when there is none.
const block = (members: ReadonlyArray<Fragment>): Option.Option<Fragment> =>
  Array.isReadonlyArrayNonEmpty(members)
    ? Option.some(
        code` {\n  ${join(
          Array.map(members, (member) => indent(member)),
          "\n  "
        )}\n}`
      )
    : Option.none()

// The names of a loader's files, as a union with a name per line.
const fileNames = (combo: ComboSpec): Option.Option<Fragment> => {
  const names = Array.dedupe(Array.filter(combo.options, (choice) => Predicate.isString(choice)))
  return combo.upload === undefined && isFileList(combo) && Array.isReadonlyArrayNonEmpty(names)
    ? Option.some(
        code`\n  | ${Array.join(
          Array.map(names, (name) => literal(name)),
          "\n  | "
        )}`
      )
    : Option.none()
}

// The inputs that list files, by name, with the fields of a DynamicGroup's rows
// under it.
const inputNames = (slots: ReadonlyArray<InputSlot>): Option.Option<Fragment> =>
  block(
    Array.getSomes(
      Array.map(slots, ({ name, spec }) =>
        Option.map(
          InputSpec.guards.Combo(spec)
            ? fileNames(spec)
            : InputSpec.guards.DynamicGroup(spec)
              ? inputNames(fieldSlots(spec))
              : Option.none(),
          (names) => property(name, names)
        )
      )
    )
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
  const classes = Array.getSomes(
    Array.map(Record.values(specs), (spec) =>
      Option.map(inputNames(nodeSlots(spec)), (names) => Tuple.make(spec.classType, property(spec.classType, names)))
    )
  )
  const module = new Codegen.Module()
  module.add(
    code`declare module "effect-comfy/graph" {\n  interface ModelNames${indent(
      Option.getOrElse(block(Array.map(classes, ([, names]) => names)), () => code` {}`)
    )}\n}`
  )
  module.add(code`export {}`)
  const header = docComment([
    "The model names of a ComfyUI server, written by `comfy models` for the editor",
    "to suggest. Everything compiles the same without this file. Do not commit it:",
    "the names are those of the files on that server."
  ])
  return { source: `${header}\n${module.print()}`, classTypes: Array.map(classes, ([classType]) => classType) }
}
