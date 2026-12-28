/**
 * Reads the workflow the app was started with, and finds out how to fill it in.
 *
 * @since 0.0.0
 */
import { Array, Effect, Option, Result, Schema } from "effect"
import { ComfyClient, type ComfyError, type ComfySchema } from "effect-comfy"
import { type EditorWorkflow, type Template, WorkflowProblem } from "effect-comfy/workflow"
import { guess, type Recipe, type Setup } from "../Recipe.ts"

/**
 * The workflow has no input that takes a picture, so there is no photo to
 * change with it.
 *
 * @since 0.0.0
 * @category errors
 */
export class NoPictureInput extends Schema.TaggedError<NoPictureInput, { readonly brand: unique symbol }>()(
  "NoPictureInput",
  {
    workflow: Schema.String
  }
) {
  /**
   * @since 0.0.0
   */
  override get message() {
    return `"${this.workflow}" has no node that loads a picture. Choose a workflow that changes a photo, with a Load Image node for it.`
  }
}

/**
 * What to start the app with: a workflow, and the inputs to use where the guess
 * is wrong.
 *
 * @since 0.0.0
 * @category models
 */
export interface Chosen {
  readonly name: string
  readonly pretend: boolean
  readonly source: ComfySchema.TemplateSource
  readonly inputs: Partial<Recipe>
}

// A workflow names the pictures it was saved with, which this ComfyUI need not have: they are the
// ones the app replaces.
const describe = Effect.fnUntraced(function* (source: ComfySchema.TemplateSource) {
  const comfy = yield* ComfyClient.ComfyClient
  return yield* comfy("DescribeTemplate", { source }).pipe(
    Effect.catchTag("TemplateInvalid", (error) =>
      comfy("DescribeTemplate", {
        source,
        uploading: Array.filterMap(error.problems, (problem) =>
          WorkflowProblem.WorkflowProblem.guards.UnknownChoice(problem)
            ? Result.succeed(`${problem.nodeId}.${problem.input}`)
            : Result.failVoid
        )
      })
    )
  )
})

/**
 * How the page fills in the workflow: what was asked for, and a guess for the
 * rest.
 *
 * @since 0.0.0
 * @category setup
 */
export const setupOf = Effect.fnUntraced(function* ({
  inputs,
  name,
  pretend,
  source
}: Chosen): Effect.fn.Return<
  Setup,
  | ComfyError.ComfyRequestError
  | ComfyError.PromptValidationError
  | ComfyError.WorkflowNotFound
  | EditorWorkflow.ConversionFailed
  | NoPictureInput
  | Template.TemplateInvalid,
  ComfyClient.ComfyClient
> {
  const guessed = guess(yield* describe(source))
  if (Option.isNone(guessed)) {
    return yield* new NoPictureInput({ workflow: name })
  }
  const setup: Setup = { name, pretend, source, recipe: { ...guessed.value, ...inputs } }
  return setup
})
