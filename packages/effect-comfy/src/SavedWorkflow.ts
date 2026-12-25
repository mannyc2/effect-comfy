/**
 * A workflow saved in ComfyUI, to run by its path with values for its inputs:
 *
 * ```ts
 * comfy("RunTemplate", {
 *   ...SavedWorkflow.make("portraits/fox.json", { "Positive.text": "a fox in snow", "KSampler.steps": 30 }),
 *   randomizeSeeds: true
 * })
 * ```
 *
 * `RunTemplate` checks the path, the names and the values when it runs. With
 * `SavedWorkflowInputs` filled from the ComfyUI, TypeScript checks them as they
 * are written.
 *
 * @since 0.0.8
 */
import { TemplateSource, WorkflowPath } from "./ComfySchema.ts"
import type { SavedWorkflowInputs } from "./SavedWorkflowInputs.ts"

// Any string, with those in `Known` suggested: `string` alone would absorb them.
type Suggesting<Known> = Known | (string & {})

/**
 * The path of a saved workflow: one that `SavedWorkflowInputs` names, which an
 * editor suggests, or any other.
 *
 * @since 0.0.8
 * @category models
 */
export type Path = Suggesting<keyof SavedWorkflowInputs>

/**
 * Inputs by address, as in `"6.text"`: the node's id, then the input. Every
 * input has one, whatever it is called. An editor suggests names instead, and
 * only `RunTemplate` checks an address.
 *
 * A node's id can be a word in a workflow written by hand. The addresses of its
 * inputs are in `SavedWorkflowInputs`, with the names.
 *
 * @since 0.0.8
 * @category models
 */
export type Addresses = Readonly<Record<`${number}.${string}` | `${number}:${string}`, unknown>>

/**
 * Values for the inputs of the saved workflow at `P`. An input left out keeps
 * the value it was saved with.
 *
 * @since 0.0.8
 * @category models
 */
export type Params<P extends string> = P extends keyof SavedWorkflowInputs
  ? { readonly [Name in keyof SavedWorkflowInputs[P]]?: SavedWorkflowInputs[P][Name] } & Addresses
  : Readonly<Record<string, unknown>>

/**
 * The `source` and `params` of a `RunTemplate` call.
 *
 * @since 0.0.8
 * @category models
 */
export interface SavedWorkflow<P extends string> {
  readonly source: typeof TemplateSource.cases.Saved.Type
  readonly params: Params<P> | undefined
}

/**
 * The saved workflow at `path`, with values for some of its inputs. Give it to
 * `RunTemplate`, on its own or spread with the call's other fields.
 *
 * It throws on a path that no saved workflow can have, as `WorkflowPath.make`
 * does, so keep it for paths written in the code.
 *
 * **Example** (Setting two inputs of a saved workflow)
 *
 * ```ts import.meta.vitest
 * import { SavedWorkflow } from "effect-comfy"
 *
 * const fox = SavedWorkflow.make("portraits/fox.json", { "Positive.text": "a fox in snow", "KSampler.steps": 30 })
 *
 * fox.source // => { _tag: "Saved", path: "portraits/fox.json" }
 * fox.params // => { "Positive.text": "a fox in snow", "KSampler.steps": 30 }
 * ```
 *
 * @since 0.0.8
 * @category constructors
 */
export const make = <const P extends Path>(path: P, params?: Params<P>): SavedWorkflow<P> => ({
  source: TemplateSource.cases.Saved.make({ path: WorkflowPath.make(path) }),
  params
})
