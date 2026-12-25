// This has TypeScript load the file in whose place a content mapper gives what to add to the interface
// below. With `*`, whoever compiles this source would have to set `allowArbitraryExtensions`.
// oxlint-disable-next-line unicorn/require-module-specifiers -- the file has nothing to export
export type {} from "../live.comfy"

/**
 * The workflows saved in a ComfyUI, by path, with the type of each input that
 * `SavedWorkflow.make` then checks and an editor suggests.
 *
 * It is empty here: TypeScript 7.1 adds what a running ComfyUI has to it, once
 * the project's `tsconfig.json` names `effect-comfy-cli` as a content mapper. A
 * workflow it does not name takes any inputs, so a program needs none of this
 * to compile.
 *
 * ```ts
 * declare module "effect-comfy" {
 *   interface SavedWorkflowInputs {
 *     "portraits/fox.json": { "Positive.text": string; "KSampler.steps": number }
 *   }
 * }
 * ```
 *
 * @since 0.0.8
 * @category models
 */
export interface SavedWorkflowInputs {}
