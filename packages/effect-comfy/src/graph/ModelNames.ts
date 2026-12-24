/**
 * The names a ComfyUI server has for the model files its loaders take, by node
 * class and input, which an editor then suggests where the class is called.
 *
 * It is empty here: `comfy models` writes a declaration file that adds a
 * server's names to it. A class or an input it does not name takes any string,
 * and so does one it names, so a program compiles the same without the file.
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
