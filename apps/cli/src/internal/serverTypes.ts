/**
 * What a ComfyUI has, as TypeScript declarations: its model files, and its
 * saved workflows with the inputs of each.
 */
import { Array, Effect, Result } from "effect"
import { ComfyClient, type ComfyError, ComfySchema } from "effect-comfy"
import { ModelCodegen, SavedWorkflowCodegen } from "effect-comfy/graph"
import { NodeSpec, Template } from "effect-comfy/workflow"

// How many model folders, or saved workflows, are asked for at once.
const CONCURRENCY = 8

/**
 * The part of what a ComfyUI has that changes while it runs: the files in its
 * model folders, and its saved workflows with the time each was saved.
 */
export interface Contents {
  readonly models: ReadonlyArray<ReadonlyArray<string>>
  readonly workflows: ReadonlyArray<ComfySchema.WorkflowEntry>
}

/** Takes a few quick requests. While it stays equal, so do `declarations`, unless ComfyUI restarts. */
export const contents: Effect.Effect<Contents, ComfyError.ComfyRequestError, ComfyClient.ComfyClient> = Effect.gen(
  function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const folders = yield* comfy("ListModelFolders")
    const models = yield* Effect.forEach(folders, (folder) => comfy("ListModels", { folder }), {
      concurrency: CONCURRENCY
    })
    return { models, workflows: yield* comfy("ListWorkflows") }
  }
)

const missingFiles = (problems: ReadonlyArray<Template.Problem>): ReadonlyArray<string> =>
  Array.map(
    Array.filter(problems, (problem) => Template.Problem.guards.UnknownChoice(problem)),
    ({ address }) => address
  )

const refused = (error: { readonly message: string }) => Effect.succeed(Result.fail(error.message))

// A saved workflow's inputs, or why ComfyUI cannot run it.
const describe = Effect.fnUntraced(function* (path: ComfySchema.WorkflowPath) {
  const comfy = yield* ComfyClient.ComfyClient
  const source = ComfySchema.TemplateSource.cases.Saved.make({ path })
  const description = yield* comfy("DescribeTemplate", { source }).pipe(
    // The picture a workflow was saved with may be gone, and a run can upload
    // another. This lets off only inputs that take uploads: a missing model still counts.
    Effect.catchTag("TemplateInvalid", ({ problems }) =>
      comfy("DescribeTemplate", { source, uploading: missingFiles(problems) })
    ),
    Effect.map((described) => Result.succeed(described)),
    Effect.catchTags({
      TemplateInvalid: (error) => refused(error),
      ConversionFailed: (error) => refused(error),
      WorkflowNotFound: (error) => refused(error),
      // Without a status nothing answered, which says nothing about the workflow.
      ComfyRequestError: (error) => (error.status === undefined ? Effect.fail(error) : refused(error))
    })
  )
  return { path, description }
})

/** Fills `ModelNames` and `SavedWorkflowInputs`, the interfaces that effect-comfy leaves empty. */
export const declarations: Effect.Effect<string, ComfyError.ComfyRequestError, ComfyClient.ComfyClient> = Effect.gen(
  function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const nodeClasses = yield* comfy("GetObjectInfo", {})
    const saved = yield* comfy("ListWorkflows")
    const workflows = yield* Effect.forEach(saved, ({ path }) => describe(path), { concurrency: CONCURRENCY })
    return `${ModelCodegen.generate(NodeSpec.fromObjectInfo(nodeClasses)).source}\n${SavedWorkflowCodegen.generate(workflows)}`
  }
)
