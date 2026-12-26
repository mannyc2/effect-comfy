/**
 * Checking workflows against a ComfyUI before queueing them, so that one it
 * would refuse, or could not run, costs no prompt and no GPU time.
 *
 * `check` asks the server, through `ComfyClient`, for the node classes the
 * workflow uses and no others, then checks the workflow as
 * `Graph.validate` does (the same check, over the server's definitions)
 * and against what only the server knows: the classes it has, the model
 * files in its folders and the files in its input folder. `checkOrFail` fails
 * with the report instead, to `yield*` before queueing. `checkAll` and
 * `checkAllOrFail` do the same for several workflows, and ask for a class they
 * share once.
 *
 * It needs only a `ComfyClient`, so it checks against one ComfyUI, a host or
 * a pool alike. Through a pool's, a class counts when any backend has it,
 * and an input's choices are those of the backend that answered; run it
 * under `PoolRouting.withBackend` to check against one backend.
 *
 * ```ts
 * const program = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   yield* ComfyPreflight.checkOrFail(workflow)
 *   return yield* comfy("QueuePrompt", { workflow })
 * })
 * ```
 *
 * @since 0.0.4
 */
import { Array, Effect, Option, Predicate, Record, Result, Schema } from "effect"
import { ComfyClient } from "./ComfyClient.ts"
import type { ComfyRequestError } from "./ComfyError.ts"
import * as FileList from "./internal/fileList.ts"
import { replaceNodes, replacementFor } from "./internal/replaceNodes.ts"
import * as Validation from "./internal/validation.ts"
import { ApiNode, type ApiWorkflow } from "./workflow/ApiWorkflow.ts"
import * as NodeSpec from "./workflow/NodeSpec.ts"
import * as Template from "./workflow/Template.ts"

/**
 * One thing wrong with a workflow, as `check` finds it. Besides the problems
 * `Graph.validate` finds (see `Graph.Problem`: `UnknownNodeClass`,
 * `MissingInput`, `WrongKind`, `NotInteger`, `BelowMin`, `AboveMax`,
 * `UnknownChoice`, `UnknownOption`, `MalformedLink`, `MissingSource`,
 * `MissingOutput`, `TypeMismatch`, `Loop`, `TooFewCopies`, `TooFewRows`,
 * `TooManyRows`, `UnknownRowInput`), here checked against the server's
 * definitions:
 *
 * - `UnknownNodeClass`: the server has no such class (a custom node it lacks),
 *   or its definition fails there; `closest` holds the server's class names
 *   nearest to it.
 * - `MalformedNode`: an entry of the workflow is not a node.
 * - `NoOutputNode`: no node saves or shows a result, so ComfyUI would run
 *   nothing and refuses the workflow. Not reported while a node's class is
 *   unknown, which may be an output node.
 * - `MissingModel`: a loader names a model file the server's list for it does
 *   not hold; `choices` holds the nearest it does, and `folder` the server's
 *   model folder whose files the list holds, when one does.
 * - `MissingInputFile`: an input the editor uploads to (`LoadImage`'s image)
 *   names a file the server's input folder does not hold; `choices` holds
 *   the nearest it does.
 *
 * @since 0.0.4
 * @category models
 */
export const Problem = Validation.Problem

/**
 * @since 0.0.4
 * @category models
 */
export type Problem = typeof Problem.Type

/**
 * What is wrong, and what to do about it.
 *
 * **Example** (Explaining a model file the server does not have)
 *
 * ```ts import.meta.vitest
 * import { ComfyPreflight } from "effect-comfy"
 * import { Template } from "effect-comfy/workflow"
 *
 * const problem = ComfyPreflight.Problem.cases.MissingModel.make({
 *   nodeId: "4",
 *   classType: "CheckpointLoaderSimple",
 *   input: "ckpt_name",
 *   file: "sd_xl_base.safetensors",
 *   choices: Template.Choices.cases.Closest.make({ choices: ["sd_xl_base_1.0.safetensors"] }),
 *   folder: "checkpoints"
 * })
 *
 * ComfyPreflight.describeProblem(problem) // => 'Node 4 (CheckpointLoaderSimple)\'s ckpt_name is "sd_xl_base.safetensors", a model file the server does not have in its checkpoints folder. Did you mean "sd_xl_base_1.0.safetensors"?'
 * ```
 *
 * @since 0.0.4
 * @category models
 */
export const describeProblem: (problem: Problem) => string = Validation.describe({
  lacks: "which this server does not have",
  otherwise: (node) =>
    `Install the custom node that provides it, or remove node ${node}. If it is installed, ComfyUI's log says why it does not work.`
})

/**
 * What `check` found wrong with one workflow: every problem, node by node in
 * the workflow's order, or none.
 *
 * @since 0.0.4
 * @category models
 */
export const Report = Schema.Struct({ problems: Schema.Array(Problem) })

/**
 * @since 0.0.4
 * @category models
 */
export type Report = typeof Report.Type

/**
 * A workflow failed its preflight. `reports` holds one report for each
 * workflow checked, in order; at least one has problems.
 *
 * @since 0.0.4
 * @category errors
 */
export class PreflightFailed extends Schema.TaggedError<PreflightFailed, { readonly brand: unique symbol }>()(
  "PreflightFailed",
  { reports: Schema.NonEmptyArray(Report) }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    const several = this.reports.length > 1
    return Array.join(
      Array.flatMap(this.reports, ({ problems }, index) =>
        Array.map(problems, (problem) =>
          several ? `Workflow ${index + 1}: ${describeProblem(problem)}` : describeProblem(problem)
        )
      ),
      "\n"
    )
  }
}

// -----------------------------------------------------------------------------
// Checking
// -----------------------------------------------------------------------------

// As many questions at once as `comfy convert` asks for node classes.
const concurrency = 4

// Every class `SearchNodes` lists, to suggest one for a class the server lacks.
const allClasses = 100_000

const decodeNode = Schema.decodeUnknownResult(ApiNode)

type Classes = Readonly<Record<string, Validation.Class>>

type Folders = ReadonlyArray<readonly [folder: string, files: ReadonlyArray<string>]>

// A workflow's nodes, and the entries that are not nodes.
const nodesOf = (
  workflow: ApiWorkflow
): { readonly nodes: Readonly<Record<string, ApiNode>>; readonly malformed: ReadonlyArray<Problem> } => {
  const [nodes, malformed] = Array.partition(Record.toEntries(workflow), ([node, value]) =>
    Result.match(decodeNode(value), {
      onSuccess: (apiNode) => Result.succeed([node, apiNode] as const),
      onFailure: (error) => Result.fail(Problem.cases.MalformedNode.make({ nodeId: node, message: error.message }))
    })
  )
  return { nodes: Record.fromEntries(nodes), malformed }
}

// The folder whose files an input's choices are: the one, of those with
// files, whose files all are among them and that has the most. A tie names
// none, since either could be meant.
const folderFor = (options: ReadonlyArray<NodeSpec.Choice>, folders: Folders): Option.Option<string> => {
  const fitting = Array.filter(
    folders,
    ([, files]) => Array.isReadonlyArrayNonEmpty(files) && Array.every(files, (file) => Array.contains(options, file))
  )
  const most = Array.reduce(fitting, 0, (top, [, files]) => Math.max(top, files.length))
  return Array.match(
    Array.filter(fitting, ([, files]) => files.length === most),
    {
      onEmpty: () => Option.none(),
      onNonEmpty: (best) => (best.length === 1 ? Option.some(Array.headNonEmpty(best)[0]) : Option.none())
    }
  )
}

// A value not among its input's choices: a file of the input folder for an
// input the editor uploads to, a model file for a list of files or a name
// that reads as one, else a choice.
const missed = (miss: Validation.Miss, folders: Folders): Problem => {
  const where = { nodeId: miss.nodeId, classType: miss.classType, input: miss.input }
  const choices = Validation.choicesFor(miss.value, miss.options)
  if (Predicate.isString(miss.value) && miss.files === "upload") {
    return Problem.cases.MissingInputFile.make({ ...where, file: miss.value, choices })
  }
  if (Predicate.isString(miss.value) && (miss.files === "model" || FileList.looksLikeFile(miss.value))) {
    return Problem.cases.MissingModel.make({
      ...where,
      file: miss.value,
      choices,
      ...Record.getSomes({ folder: folderFor(miss.options, folders) })
    })
  }
  return Validation.notInList(miss)
}

// Whether ComfyUI would refuse the workflow for having no output node: every
// node read, every class known, and none an output node.
const lacksOutputNode = (
  nodes: Readonly<Record<string, ApiNode>>,
  malformed: ReadonlyArray<Problem>,
  classes: Classes
): boolean =>
  Array.isReadonlyArrayEmpty(malformed) &&
  Array.every(Record.values(nodes), (node) =>
    Option.exists(Record.get(classes, node.class_type), (nodeClass) => nodeClass.outputNode !== true)
  )

const classTypesOf = (workflows: ReadonlyArray<ApiWorkflow>): ReadonlyArray<string> =>
  Array.dedupe(Array.flatMap(workflows, (workflow) => Template.classTypes(workflow)))

// Those of `classTypes` that the server has: it answers with none for the others.
const classesNamed = (comfy: ComfyClient["Service"], classTypes: ReadonlyArray<string>) =>
  Effect.map(
    Effect.forEach(classTypes, (nodeClass) => comfy("GetObjectInfo", { nodeClass }), { concurrency }),
    (answers): Classes =>
      Record.fromEntries(
        Array.map(
          Array.flatMap(answers, (info) => Record.values(NodeSpec.fromObjectInfo(info))),
          (spec) => [spec.classType, Validation.fromSpec(spec)] as const
        )
      )
  )

// The workflows as ComfyUI checks them, once it has put its replacements in
// for the classes it lacks, with the classes they use. `known` is every class
// the server has, when one is still missing, to suggest the nearest.
const readAll = Effect.fnUntraced(function* (comfy: ComfyClient["Service"], workflows: ReadonlyArray<ApiWorkflow>) {
  const classTypes = classTypesOf(workflows)
  const own = yield* classesNamed(comfy, classTypes)
  const lacking = Array.filter(classTypes, (classType) => !Record.has(own, classType))
  if (Array.isReadonlyArrayEmpty(lacking)) {
    return { workflows, classes: own, known: [] }
  }
  const replacements = yield* comfy("GetNodeReplacements")
  const newClasses = Array.map(
    Array.getSomes(Array.map(lacking, (classType) => replacementFor(replacements, classType))),
    ({ newClass }) => newClass
  )
  const classes = { ...own, ...(yield* classesNamed(comfy, Array.difference(Array.dedupe(newClasses), classTypes))) }
  const has = (classType: string): boolean => Record.has(classes, classType)
  const replaced = Array.map(workflows, (workflow) =>
    replaceNodes(workflow, replacements, (classType) => has(classType))
  )
  const known = Array.every(classTypesOf(replaced), (classType) => has(classType))
    ? []
    : Array.map((yield* comfy("SearchNodes", { limit: allClasses })).nodes, (node) => ({
        classType: node.name,
        title: node.displayName
      }))
  return { workflows: replaced, classes, known }
})

// The server's model folders and the files of each. When one cannot be listed,
// there are none: a file could be of that one as well as of another.
const modelFolders = (comfy: ComfyClient["Service"]): Effect.Effect<Folders> =>
  comfy("ListModelFolders").pipe(
    Effect.flatMap((folders) =>
      Effect.forEach(
        folders,
        (folder) => Effect.map(comfy("ListModels", { folder }), (files) => [folder, files] as const),
        { concurrency }
      )
    ),
    Effect.catchTag("ComfyRequestError", () => Effect.succeed([]))
  )

/**
 * Checks several workflows as `check` does one, and gives a report for each,
 * in the order of `workflows`: the first report is the first workflow's. It
 * asks the server for each node class once, and for its classes' names and
 * its model folders at most once, however many of the workflows need them.
 *
 * **Example** (Finding which of several workflows the server cannot run)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyPreflight } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const workflows = [Samples.txt2img, { "1": { class_type: "KSamplr", inputs: {} } }]
 *
 * const reports = await Effect.runPromise(
 *   ComfyPreflight.checkAll(workflows).pipe(Effect.provide(FakeComfy.layerClient))
 * )
 * reports.map((report) => report.problems.map((problem) => problem._tag)) // => [[], ["UnknownNodeClass"]]
 * reports[1]?.problems[0] // => { _tag: "UnknownNodeClass", nodeId: "1", classType: "KSamplr", closest: ["KSampler"] }
 * ```
 *
 * @since 0.0.5
 * @category checking
 */
export const checkAll = Effect.fnUntraced(function* (
  workflows: ReadonlyArray<ApiWorkflow>
): Effect.fn.Return<ReadonlyArray<Report>, ComfyRequestError, ComfyClient> {
  const comfy = yield* ComfyClient
  const { classes, known, workflows: sent } = yield* readAll(comfy, workflows)
  const reportsWith = (folders: Folders): ReadonlyArray<Report> =>
    Array.map(sent, (workflow) => {
      const { malformed, nodes } = nodesOf(workflow)
      return {
        problems: [
          ...malformed,
          ...Validation.check(
            nodes,
            (classType) => Record.get(classes, classType),
            known,
            (miss) => missed(miss, folders)
          ),
          ...(lacksOutputNode(nodes, malformed, classes) ? [Problem.cases.NoOutputNode.make({})] : [])
        ]
      }
    })
  const reports = reportsWith([])
  // The folders are asked for only to say which one a missing model file goes in.
  return Array.some(reports, ({ problems }) => Array.some(problems, (problem) => Problem.guards.MissingModel(problem)))
    ? reportsWith(yield* modelFolders(comfy))
    : reports
})

/**
 * Checks a workflow against the ComfyUI the client reaches, and reports every
 * problem it finds. It asks the server for the node classes the workflow uses,
 * once each, for its classes' names only when one is missing (to suggest the
 * nearest), and for its model folders only when a model file is missing (to
 * name the folder it goes in). For several workflows, use `checkAll`.
 *
 * ComfyUI puts another class in for one it renamed or retired
 * (`GetNodeReplacements`) before it checks a prompt. So does this: a node of
 * such a class is no problem in itself, and one with a problem is described as
 * the class ComfyUI runs.
 *
 * Its checks are `Graph.validate`'s, over the server's definitions, so it
 * shares their limits (see `Graph.validate`), except that it knows each
 * input's choices: it reports a model file not in a loader's list and a file
 * not in the input folder, and, as ComfyUI does, takes the name of a file in
 * a folder under the input folder, or annotated as one of the output or temp
 * folder (`ComfyUI_00001_.png [output]`), which the list does not show. A
 * custom node's own check of its inputs (`VALIDATE_INPUTS`), which the
 * server's definitions do not show, may take a value this refuses.
 *
 * **Example** (Finding a model file the server does not have)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyPreflight } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const workflow = {
 *   ...Samples.txt2img,
 *   "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sd_xl_base.safetensors" } }
 * }
 *
 * const report = await Effect.runPromise(ComfyPreflight.check(workflow).pipe(Effect.provide(FakeComfy.layerClient)))
 * report.problems.map((problem) => problem._tag) // => ["MissingModel"]
 * report.problems.map((problem) => ComfyPreflight.describeProblem(problem)) // => ['Node 4 (CheckpointLoaderSimple)\'s ckpt_name is "sd_xl_base.safetensors", a model file the server does not have in its checkpoints folder. Did you mean "sd_xl_base_1.0.safetensors"?']
 * ```
 *
 * @since 0.0.4
 * @category checking
 */
export const check = (workflow: ApiWorkflow): Effect.Effect<Report, ComfyRequestError, ComfyClient> =>
  Effect.map(checkAll([workflow]), (reports) => Option.getOrElse(Array.head(reports), () => ({ problems: [] })))

/**
 * Checks several workflows as `checkAll` does, and fails with
 * `PreflightFailed` when any has a problem. The error holds the report of
 * every workflow, in order, and its message says which one each problem is in.
 *
 * **Example** (Refusing a batch before any of it is queued)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyPreflight } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const small = { ...Samples.txt2img, "5": { class_type: "EmptyLatentImage", inputs: { width: 8, height: 512, batch_size: 1 } } }
 *
 * const error = await Effect.runPromise(
 *   Effect.flip(ComfyPreflight.checkAllOrFail([Samples.txt2img, small])).pipe(Effect.provide(FakeComfy.layerClient))
 * )
 * error.message // => "Workflow 2: Node 5 (EmptyLatentImage)'s width is 8, below its minimum of 16. Give it 16 or more."
 * ```
 *
 * @since 0.0.5
 * @category checking
 */
export const checkAllOrFail = (
  workflows: ReadonlyArray<ApiWorkflow>
): Effect.Effect<void, PreflightFailed | ComfyRequestError, ComfyClient> =>
  Effect.flatMap(checkAll(workflows), (reports) =>
    Array.isReadonlyArrayNonEmpty(reports) &&
    Array.some(reports, (report) => Array.isReadonlyArrayNonEmpty(report.problems))
      ? Effect.fail(new PreflightFailed({ reports }))
      : Effect.void
  )

/**
 * Checks a workflow as `check` does, and fails with `PreflightFailed`, holding
 * its report, when it has a problem: a step to `yield*` before queueing.
 *
 * **Example** (Refusing a workflow before it is queued)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { ComfyPreflight } from "effect-comfy"
 * import { FakeComfy, Samples } from "effect-comfy/testing"
 *
 * const workflow = { ...Samples.txt2img, "5": { class_type: "EmptyLatentImage", inputs: { width: 8, height: 512, batch_size: 1 } } }
 *
 * const error = await Effect.runPromise(
 *   Effect.flip(ComfyPreflight.checkOrFail(workflow)).pipe(Effect.provide(FakeComfy.layerClient))
 * )
 * error.message // => "Node 5 (EmptyLatentImage)'s width is 8, below its minimum of 16. Give it 16 or more."
 * ```
 *
 * @since 0.0.4
 * @category checking
 */
export const checkOrFail = (
  workflow: ApiWorkflow
): Effect.Effect<void, PreflightFailed | ComfyRequestError, ComfyClient> => checkAllOrFail([workflow])
