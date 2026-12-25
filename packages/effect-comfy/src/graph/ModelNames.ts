// As in `SavedWorkflowInputs.ts`, for a program that imports only `effect-comfy/graph`.
// oxlint-disable-next-line unicorn/require-module-specifiers -- the file has nothing to export
export type {} from "../../live.comfy"

/**
 * The names a ComfyUI server has for the model files its loaders take, by node
 * class and input, which an editor then suggests where the class is called.
 *
 * It is empty here. `comfy models` writes a declaration file that adds a
 * server's names to it, and TypeScript 7.1 adds those of a running ComfyUI once
 * the project's `tsconfig.json` names `effect-comfy-cli` as a content mapper. A
 * class or an input it does not name takes any string, and so does one it names,
 * so a program compiles the same without either.
 *
 * ```ts
 * declare module "effect-comfy/graph" {
 *   interface ModelNames {
 *     CheckpointLoaderSimple: { ckpt_name: "sd_xl_base_1.0.safetensors" | "v1-5-pruned-emaonly.safetensors" }
 *   }
 * }
 * ```
 *
 * @since 0.0.6
 * @category models
 */
export interface ModelNames {}
