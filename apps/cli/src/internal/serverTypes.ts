/**
 * What a ComfyUI has, as TypeScript declarations: its model files, and its
 * saved workflows with the inputs of each.
 */
import { Array, type Cause, Effect, Predicate, Result } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { ModelCodegen, SavedWorkflowCodegen } from "effect-comfy/graph"
import { NodeSpec, WorkflowProblem } from "effect-comfy/workflow"

const { guards } = WorkflowProblem.WorkflowProblem

// How many model folders, or saved workflows, are asked for at once.
const CONCURRENCY = 8

// How long a call may take before it counts as left open: those of `contents`, and those about node
// classes, for which ComfyUI looks through its folders. Each call has that long, since all of them
// together can take a slow ComfyUI, or one with many workflows, longer.
const QUICK = "1 minute"
const SLOW = "5 minutes"

// ComfyUI names these beside its model folders, and lists every file in them: the code of all custom
// nodes, and pictures to train with. Neither holds a model.
const NOT_MODELS = ["custom_nodes", "datasets"]

/** ComfyUI did not answer a call, or not in time. */
export type Unanswered = ComfyError.ComfyRequestError | Cause.TimeoutError

/**
 * The part of what a ComfyUI has that can change: the files in its model
 * folders, its saved workflows with the time each was saved, and its node
 * classes, which it reads as it starts.
 */
export interface Contents {
  /**
   * Another one each time ComfyUI starts. There is none from one older than 0.47, nor from a host
   * with several, unless the calls say which of them they are for.
   */
  readonly bootId: unknown
  readonly models: ReadonlyArray<ReadonlyArray<string>>
  readonly workflows: ReadonlyArray<ComfySchema.WorkflowEntry>
}

// Whether an error passes, such as a busy host's, and so says nothing about what was asked for. A 500
// may come each time, and then the rest has to do without what was asked for.
const isPassing = (error: ComfyError.ComfyRequestError): boolean =>
  ComfyError.isTransient(error) && error.status !== 500

// The files in a model folder: none in one that ComfyUI fails to read, as when its drive is gone.
const filesIn = Effect.fnUntraced(function* (folder: string) {
  const comfy = yield* ComfyClient.ComfyClient
  return yield* comfy("ListModels", { folder }).pipe(
    Effect.catchIf(
      (error) => !isPassing(error),
      () => Effect.succeed<ReadonlyArray<string>>([])
    ),
    Effect.timeout(QUICK)
  )
})

/**
 * Takes a few quick requests, and says when `declarations` are worth asking for again. It does not
 * show every change: a host lists the models of all its ComfyUIs as one, and a custom node can read
 * its choices from a file of its own.
 */
export const contents: Effect.Effect<Contents, Unanswered, ComfyClient.ComfyClient> = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const { server_boot_id: bootId } = yield* comfy("GetFeatures").pipe(
    // 404 is from a ComfyUI that is older still, and 400 from a host that has to be told which one.
    Effect.catchIf(
      ({ status }) => status === 404 || status === 400,
      () => Effect.succeed<ComfySchema.ServerFeatures>({})
    ),
    Effect.timeout(QUICK)
  )
  const folders = yield* Effect.timeout(comfy("ListModelFolders"), QUICK)
  const models = yield* Effect.forEach(
    Array.filter(folders, (folder) => !Array.contains(NOT_MODELS, folder)),
    (folder) => filesIn(folder),
    { concurrency: CONCURRENCY }
  )
  return { bootId, models, workflows: yield* Effect.timeout(comfy("ListWorkflows"), QUICK) }
})

const missingFiles = (problems: ReadonlyArray<WorkflowProblem.WorkflowProblem>): ReadonlyArray<string> =>
  Array.map(
    Array.filter(problems, (problem) => guards.UnknownChoice(problem)),
    ({ input, nodeId }) => `${nodeId}.${input}`
  )

// What is wrong with a saved workflow, without the values in it. When an update of a node
// changes its inputs, the values saved for it can be in each other's place, a prompt among them.
const reasonOf = (problem: WorkflowProblem.WorkflowProblem): string =>
  "input" in problem && (guards.BadValue(problem) || "value" in problem || "file" in problem)
    ? `${problem.nodeId}.${problem.input} holds a value that this ComfyUI does not take, such as a file it does not have.`
    : WorkflowProblem.describe(problem)

const refused = (reason: string) => Effect.succeed(Result.fail(reason))

// A saved workflow's inputs, or why they are not known.
const describe = Effect.fnUntraced(function* (path: ComfySchema.WorkflowPath) {
  const comfy = yield* ComfyClient.ComfyClient
  const source = ComfySchema.TemplateSource.cases.Saved.make({ path })
  const description = yield* Effect.timeout(comfy("DescribeTemplate", { source }), SLOW).pipe(
    // The picture a workflow was saved with may be gone, and a run can upload
    // another. This lets off only inputs that take uploads: a missing model still counts.
    Effect.catchTag("TemplateInvalid", (invalid) => {
      const uploading = missingFiles(invalid.problems)
      return Array.isReadonlyArrayNonEmpty(uploading)
        ? Effect.timeout(comfy("DescribeTemplate", { source, uploading }), SLOW)
        : Effect.fail(invalid)
    }),
    Effect.map((described) => Result.succeed(described)),
    Effect.catchTags({
      TemplateInvalid: ({ problems }) =>
        refused(
          Array.join(
            Array.map(problems, (problem) => reasonOf(problem)),
            "\n"
          )
        ),
      PromptValidationError: ({ message }) => refused(message),
      ConversionFailed: ({ message }) => refused(message),
      WorkflowNotFound: ({ message }) => refused(message),
      ComfyRequestError: (error) => {
        // The error could quote the file.
        if (Predicate.isTagged(error.reason, "InvalidAnswer")) {
          return refused("The answer about it could not be read. The file may hold something else than a workflow.")
        }
        return isPassing(error) ? Effect.fail(error) : refused(error.message)
      }
    })
  )
  return { path, description }
})

/** Fills `ModelNames` and `SavedWorkflowInputs`, the interfaces that effect-comfy leaves empty. */
export const declarations: Effect.Effect<string, Unanswered, ComfyClient.ComfyClient> = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const specs = NodeSpec.fromObjectInfo(yield* Effect.timeout(comfy("GetObjectInfo", {}), SLOW))
  const saved = yield* Effect.timeout(comfy("ListWorkflows"), QUICK)
  const workflows = yield* Effect.forEach(saved, ({ path }) => describe(path), { concurrency: CONCURRENCY })
  return `${ModelCodegen.generate(specs).source}\n${SavedWorkflowCodegen.generate(workflows)}`
})
