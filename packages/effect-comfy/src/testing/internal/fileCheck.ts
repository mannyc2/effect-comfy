/** ComfyUI's check of the files that a prompt's loaders name. */
import { Array, HashSet, Option, Record, Schema, String } from "effect"
import type * as ApiWorkflow from "../../workflow/ApiWorkflow.ts"
import * as FileLoaders from "./fileLoaders.ts"
import * as Python from "./python.ts"
import { comfyFolders, inputFolder, pathOf } from "./folders.ts"
import { classTypeOf, inputsOf, readBy } from "./nodes.ts"

/**
 * ComfyUI's `annotated_filepath`: a name that ends in `[output]`, `[input]` or
 * `[temp]` is in that folder, whatever `type` says, and loses the annotation
 * and the character before it, meant to be a space.
 */
export const annotatedFilepath = (
  name: string
): readonly [name: string, folder: Option.Option<ReadonlyArray<string>>] =>
  Option.getOrElse(
    Array.findFirst(Record.toEntries(comfyFolders), ([type, folder]) =>
      String.endsWith(name, `[${type}]`)
        ? Option.some([String.slice(name, 0, -type.length - 3), Option.some(folder)] as const)
        : Option.none()
    ),
    () => [name, Option.none()] as const
  )

// Where a loader looks for the file it names: the folder its annotation names,
// or else the input folder, and the path in it. None for a path that climbs
// out of that folder.
const placeOf = (name: string) => {
  const [filename, annotated] = annotatedFilepath(name)
  const folder = Option.getOrElse(annotated, () => inputFolder)
  return Option.map(Python.within(folder, Python.resolve(folder, filename)), (inside) => ({ folder, inside }))
}

/**
 * ComfyUI's `folder_paths.exists_annotated_filepath`: whether a value names a
 * file or folder the fake holds. A folder of ComfyUI's own is always there.
 */
export const existsAnnotated = (images: Readonly<Record<string, Uint8Array>>, name: string): boolean =>
  Option.exists(placeOf(name), ({ folder, inside }) => {
    const path = pathOf([...folder, ...inside])
    return (
      Array.isReadonlyArrayEmpty(inside) ||
      Record.has(images, path) ||
      Array.some(Record.keys(images), (stored) => String.startsWith(stored, `${path}/`))
    )
  })

/**
 * Whether a loader's choices never list the file a value names: ComfyUI lists
 * the files in the input folder itself, not those in a folder there, such as
 * the editor's `pasted`, nor those of its other folders (`a.png [output]`).
 */
export const isUnlisted = (name: string): boolean =>
  Option.exists(placeOf(name), ({ folder, inside }) => folder !== inputFolder || inside.length > 1)

// One issue of a node in ComfyUI's validation report, as it sends it.
interface Issue {
  readonly type: string
  readonly message: string
  readonly details: string
  readonly extra_info: Readonly<Record<string, unknown>>
}

// A node's entry in the report's `node_errors`.
interface NodeReport {
  readonly errors: ReadonlyArray<Issue>
  readonly dependent_outputs: ReadonlyArray<string>
  readonly class_type: string
}

// What the fake's check of a prompt's files found, as ComfyUI's
// `validate_prompt` reports it: whether every output failed, so that
// `POST /prompt` refuses the prompt, the `details` of that refusal, and the
// report on each node that failed.
interface FileCheck {
  /** The output nodes that passed, which ComfyUI runs. */
  readonly good: ReadonlyArray<string>
  /** The output nodes that failed, which it does not. */
  readonly failed: ReadonlyArray<string>
  readonly refused: boolean
  readonly details: string
  readonly nodeErrors: Readonly<Record<string, NodeReport>>
}

const decodeOutputNode = Schema.decodeUnknownOption(Schema.Struct({ output_node: Schema.Literal(true) }))

// The issues of a node's own check: a loader's whose file is not there, as
// `validate_inputs` reports the reason its `VALIDATE_INPUTS` gives.
const ownIssues = (
  exists: (file: string) => boolean,
  workflow: ApiWorkflow.ApiWorkflow,
  node: string
): ReadonlyArray<Issue> =>
  Option.match(FileLoaders.fileOf(classTypeOf(workflow, node), inputsOf(workflow, node)), {
    onNone: () => [],
    onSome: ({ file, input, kind }) =>
      exists(file)
        ? []
        : [
            {
              type: "custom_validation_failed",
              message: "Custom validation failed for node",
              details: `${input} - Invalid ${kind} file: ${file}`,
              extra_info: { input_name: input }
            }
          ]
  })

/**
 * ComfyUI's `validate_prompt`, for the one check the fake makes of a node: that
 * a loader's file `exists`. It checks each output node (each whose class the node
 * classes call one, or do not have when it reads another node and none reads it,
 * among `targets` when the body names them), and every node it links to before it;
 * a node fails when its own check does or a node it links to fails. As in ComfyUI,
 * an output that fails adds itself to the `dependent_outputs` of every node
 * checked so far whose own check failed, and the refusal's `details` give the
 * issues of the outputs themselves. A prompt with no output node is not refused
 * here: the fake queues it, where ComfyUI answers `prompt_no_outputs`.
 */
export const checkFiles = (
  classes: Readonly<Record<string, unknown>>,
  exists: (file: string) => boolean,
  workflow: ApiWorkflow.ApiWorkflow,
  targets: ReadonlyArray<string> | undefined
): FileCheck => {
  const read = HashSet.fromIterable(Array.flatMap(Record.keys(workflow), (node) => readBy(workflow, node)))
  const isOutput = (node: string) =>
    (targets === undefined || Array.contains(targets, node)) &&
    Option.match(Record.get(classes, classTypeOf(workflow, node)), {
      onNone: () => !HashSet.has(read, node) && Array.isReadonlyArrayNonEmpty(readBy(workflow, node)),
      onSome: (definition) => Option.isSome(decodeOutputNode(definition))
    })
  const outputs = Array.filter(Record.keys(workflow), (node) => isOutput(node))
  // Each node checked, in the order its check ended, as ComfyUI's `validated` dict.
  const validated = new Map<string, { readonly valid: boolean; readonly issues: ReadonlyArray<Issue> }>()
  const validate = (node: string, visiting: ReadonlyArray<string>): boolean => {
    const done = validated.get(node)
    if (done !== undefined) {
      return done.valid
    }
    // A cycle, which ComfyUI refuses and the fake does not check for.
    if (Array.contains(visiting, node)) {
      return true
    }
    const upstream = Array.filter(readBy(workflow, node), (id) => Record.has(workflow, id))
    // Every link is checked, as ComfyUI checks every input, before the node's own check.
    const linked = Array.map(upstream, (id) => validate(id, [...visiting, node]))
    const issues = ownIssues(exists, workflow, node)
    const valid = Array.every(linked, (passed) => passed) && Array.isReadonlyArrayEmpty(issues)
    validated.set(node, { valid, issues })
    return valid
  }
  const reports = new Map<string, NodeReport>()
  const refusedFor: Array<Issue> = []
  const good: Array<string> = []
  const failed: Array<string> = []
  for (const output of outputs) {
    if (validate(output, [])) {
      good.push(output)
      continue
    }
    failed.push(output)
    refusedFor.push(...(validated.get(output)?.issues ?? []))
    for (const [node, result] of validated) {
      if (!result.valid && Array.isReadonlyArrayNonEmpty(result.issues)) {
        const report = reports.get(node)
        reports.set(node, {
          errors: result.issues,
          dependent_outputs: [...(report?.dependent_outputs ?? []), output],
          class_type: classTypeOf(workflow, node)
        })
      }
    }
  }
  return {
    good,
    failed,
    refused: Array.isReadonlyArrayNonEmpty(outputs) && !Array.isReadonlyArrayNonEmpty(good),
    details: Array.join(
      Array.map(refusedFor, (issue) => `${issue.message}: ${issue.details}`),
      "\n"
    ),
    nodeErrors: Record.fromEntries(reports)
  }
}
