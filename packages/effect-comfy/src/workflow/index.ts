/**
 * ComfyUI's workflow formats and node definitions, read and checked without
 * a server: everything here is pure.
 *
 * @since 0.0.0
 */

/**
 * ComfyUI's API format, the workflow `POST /api/prompt` takes.
 *
 * @since 0.0.0
 */
export * as ApiWorkflow from "./ApiWorkflow.ts"

/**
 * ComfyUI's editor format (File > Save, the workflow browser, the template
 * gallery) and its conversion to the API format.
 *
 * @since 0.0.0
 */
export * as EditorWorkflow from "./EditorWorkflow.ts"

/**
 * ComfyUI's node definitions (`GET /api/object_info`) in one shape.
 *
 * @since 0.0.0
 */
export * as NodeSpec from "./NodeSpec.ts"

/**
 * What to link to a node, the likeliest first.
 *
 * @since 0.0.8
 */
export * as NodeSuggestions from "./NodeSuggestions.ts"

/**
 * The workflow ComfyUI stores in the images it saves.
 *
 * @since 0.0.0
 */
export * as PngMetadata from "./PngMetadata.ts"

/**
 * What goes where in a picture, as ComfyUI's layout nodes read it.
 *
 * @since 0.0.13
 */
export * as PromptElement from "./PromptElement.ts"

/**
 * What made a picture: its prompt, models and settings.
 *
 * @since 0.0.8
 */
export * as Recipe from "./Recipe.ts"

/**
 * API-format workflows whose inputs can be named and set.
 *
 * @since 0.0.0
 */
export * as Template from "./Template.ts"

/**
 * A workflow in either of ComfyUI's formats, and which one it is in.
 *
 * @since 0.0.13
 */
export * as Workflow from "./Workflow.ts"

/**
 * What can be wrong with a workflow, for everything here that checks one.
 *
 * @since 0.0.13
 */
export * as WorkflowProblem from "./WorkflowProblem.ts"
