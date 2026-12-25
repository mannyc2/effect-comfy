/**
 * What a ComfyUI has, as TypeScript declarations: its model files, and its
 * saved workflows with the inputs of each.
 */
import { Array, type Cause, Effect, Result } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { ModelCodegen, SavedWorkflowCodegen } from "effect-comfy/graph"
import { NodeSpec, Template } from "effect-comfy/workflow"

// How many model folders, or saved workflows, are asked for at once.
const CONCURRENCY = 8

// Gives up on a call that ComfyUI leaves open. Each has its own minute, since
// all of them together can take a slow ComfyUI, or one with many workflows, longer.
const inTime = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.timeout(call, "1 minute")

/** ComfyUI did not answer a call, or not in time. */
export type Unanswered = ComfyError.ComfyRequestError | Cause.TimeoutError

/**
 * The part of what a ComfyUI has that changes while it runs: the files in its
 * model folders, and its saved workflows with the time each was saved.
 */
export interface Contents {
  readonly models: ReadonlyArray<ReadonlyArray<string>>
  readonly workflows: ReadonlyArray<ComfySchema.WorkflowEntry>
}

/** Takes a few quick requests. While it stays equal, so do `declarations`, unless ComfyUI restarts. */
export const contents: Effect.Effect<Contents, Unanswered, ComfyClient.ComfyClient> = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const folders = yield* inTime(comfy("ListModelFolders"))
  const models = yield* Effect.forEach(folders, (folder) => inTime(comfy("ListModels", { folder })), {
    concurrency: CONCURRENCY
  })
  return { models, workflows: yield* inTime(comfy("ListWorkflows")) }
})

const missingFiles = (problems: ReadonlyArray<Template.Problem>): ReadonlyArray<string> =>
  Array.map(
    Array.filter(problems, (problem) => Template.Problem.guards.UnknownChoice(problem)),
    ({ address }) => address
  )

// What is wrong with a saved workflow, without the values in it. When an update of a node
// changes its inputs, the values saved for it can be in each other's place, a prompt among them.
const reasonOf = (problem: Template.Problem): string =>
  Template.Problem.guards.BadValue(problem) || Template.Problem.guards.UnknownChoice(problem)
    ? `${problem.address} holds a value that this ComfyUI does not take, such as a file it does not have.`
    : Template.describeProblem(problem)

const refused = (error: { readonly message: string }) => Effect.succeed(Result.fail(error.message))

// A saved workflow's inputs, or why ComfyUI cannot run it.
const describe = Effect.fnUntraced(function* (path: ComfySchema.WorkflowPath) {
  const comfy = yield* ComfyClient.ComfyClient
  const source = ComfySchema.TemplateSource.cases.Saved.make({ path })
  const description = yield* inTime(comfy("DescribeTemplate", { source })).pipe(
    // The picture a workflow was saved with may be gone, and a run can upload
    // another. This lets off only inputs that take uploads: a missing model still counts.
    Effect.catchTag("TemplateInvalid", ({ problems }) =>
      inTime(comfy("DescribeTemplate", { source, uploading: missingFiles(problems) }))
    ),
    Effect.map((described) => Result.succeed(described)),
    Effect.catchTags({
      TemplateInvalid: ({ problems }) =>
        refused({
          message: Array.join(
            Array.map(problems, (problem) => reasonOf(problem)),
            "\n"
          )
        }),
      ConversionFailed: (error) => refused(error),
      WorkflowNotFound: (error) => refused(error),
      // An error that passes, such as a busy host's, says nothing about the workflow. A 500
      // does: ComfyUI gives it each time for a node class whose definition fails.
      ComfyRequestError: (error) =>
        ComfyError.isTransient(error) && error.status !== 500 ? Effect.fail(error) : refused(error)
    })
  )
  return { path, description }
})

/** Fills `ModelNames` and `SavedWorkflowInputs`, the interfaces that effect-comfy leaves empty. */
export const declarations: Effect.Effect<string, Unanswered, ComfyClient.ComfyClient> = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const nodeClasses = yield* inTime(comfy("GetObjectInfo", {}))
  const saved = yield* inTime(comfy("ListWorkflows"))
  const workflows = yield* Effect.forEach(saved, ({ path }) => describe(path), { concurrency: CONCURRENCY })
  return `${ModelCodegen.generate(NodeSpec.fromObjectInfo(nodeClasses)).source}\n${SavedWorkflowCodegen.generate(workflows)}`
})
