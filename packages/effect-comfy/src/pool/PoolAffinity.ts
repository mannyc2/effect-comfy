/**
 * Which model files make a workflow's affinity key: the key
 * `ComfyRouter.layerConsistentHash` places a write by, so that workflows
 * loading the same models go to the GPU that already holds them.
 *
 * Each loader input that names a model file has a tier, by how heavy the
 * weights it loads are (`Tier`). By default only the heaviest two, `model`
 * and `encoder`, make the key: a workflow that changes its LoRA, VAE or
 * ControlNet keeps the key of its base model, and stays on the GPU holding
 * it, rather than moving to one that must load the base model again for a
 * file a fraction of its size. A workflow that loads neither keys on the
 * heaviest tier it loads, so an upscale-only workflow still goes where its
 * upscaler is.
 *
 * `builtinLoaders` describes ComfyUI's own loaders and those of ComfyUI-GGUF.
 * Configure the tiers, and add loaders of custom nodes, with `layer`: provide
 * it where the pool's handlers are built (`ComfyPool.layerClient`,
 * `ComfyPool.layerComfyClient`, `ComfyPool.layerHandlers`, `MultiHost.layer`),
 * as you provide the router. The router and the pool read it each time they
 * work out a key, from the same place, so a `Run` and a `RunTemplate` of one
 * workflow get the same key.
 *
 * @since 0.0.4
 */
import { Context, Effect, Layer, type Option, Schema } from "effect"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import { extractWorkflowAffinity, tierOrder } from "./internal/affinity.ts"

/**
 * How heavy the weights a loader input loads are, heaviest first:
 *
 * - `model`: the diffusion model: a checkpoint, a UNet or diffusion model
 *   (GGUF ones too), a diffusers folder.
 * - `encoder`: text, vision and audio encoders: CLIP, T5 and the other text
 *   encoders, CLIP vision, audio encoders.
 * - `vae`: image and audio VAEs.
 * - `processor`: a model that works on images, video or latents by itself:
 *   upscale and latent upscale models, frame interpolation, optical flow,
 *   depth and geometry estimation, background removal, face and body
 *   detection.
 * - `adapter`: what patches or guides the diffusion model: LoRAs (as
 *   hooks too), ControlNets, style models, GLIGEN, hypernetworks, model
 *   patches, PhotoMaker.
 *
 * @since 0.0.4
 * @category models
 */
export const Tier = Schema.Literals(tierOrder)

/**
 * @since 0.0.4
 * @category models
 */
export type Tier = typeof Tier.Type

/**
 * The loader inputs that name model files: by node class, then by input, the
 * tier of the file each one names. A DynamicGroup's rows are written with
 * `*` for the row's index: `loras.*.lora_name` is the `lora_name` of each row
 * of `loras` (`loras.0.lora_name`, `loras.1.lora_name`), as V3 nodes such as
 * `LoadLoraModel` name them.
 *
 * @since 0.0.4
 * @category models
 */
export type Loaders = Readonly<Record<string, Readonly<Record<string, Tier>>>>

/**
 * The loaders of ComfyUI 0.46.4 that name a model file, and the loaders of
 * ComfyUI-GGUF (`UnetLoaderGGUF`, `CLIPLoaderGGUF` and its dual, triple and
 * quadruple forms). Inputs that name no weights are left out:
 * `CheckpointLoader`'s `config_name` (a YAML file), and `ConditioningLoader`
 * (saved conditioning).
 *
 * @since 0.0.4
 * @category loaders
 */
export const builtinLoaders: Loaders = {
  CheckpointLoaderSimple: { ckpt_name: "model" },
  CheckpointLoader: { ckpt_name: "model" },
  ImageOnlyCheckpointLoader: { ckpt_name: "model" },
  unCLIPCheckpointLoader: { ckpt_name: "model" },
  DiffusersLoader: { model_path: "model" },
  UNETLoader: { unet_name: "model" },
  UnetLoaderGGUF: { unet_name: "model" },
  UnetLoaderGGUFAdvanced: { unet_name: "model" },

  CLIPLoader: { clip_name: "encoder" },
  DualCLIPLoader: { clip_name1: "encoder", clip_name2: "encoder" },
  TripleCLIPLoader: { clip_name1: "encoder", clip_name2: "encoder", clip_name3: "encoder" },
  QuadrupleCLIPLoader: { clip_name1: "encoder", clip_name2: "encoder", clip_name3: "encoder", clip_name4: "encoder" },
  CLIPLoaderGGUF: { clip_name: "encoder" },
  DualCLIPLoaderGGUF: { clip_name1: "encoder", clip_name2: "encoder" },
  TripleCLIPLoaderGGUF: { clip_name1: "encoder", clip_name2: "encoder", clip_name3: "encoder" },
  QuadrupleCLIPLoaderGGUF: {
    clip_name1: "encoder",
    clip_name2: "encoder",
    clip_name3: "encoder",
    clip_name4: "encoder"
  },
  CLIPVisionLoader: { clip_name: "encoder" },
  AudioEncoderLoader: { audio_encoder_name: "encoder" },
  // LTX-2's text encoder: a text encoder file and the checkpoint its
  // connector weights are read from.
  LTXAVTextEncoderLoader: { text_encoder: "encoder", ckpt_name: "encoder" },

  VAELoader: { vae_name: "vae" },
  // LTX-2's audio VAE, read from its checkpoint.
  LTXVAudioVAELoader: { ckpt_name: "vae" },

  UpscaleModelLoader: { model_name: "processor" },
  LatentUpscaleModelLoader: { model_name: "processor" },
  FrameInterpolationModelLoader: { model_name: "processor" },
  OpticalFlowLoader: { model_name: "processor" },
  LoadDA3Model: { model_name: "processor" },
  LoadMoGeModel: { model_name: "processor" },
  LoadBackgroundRemovalModel: { bg_removal_name: "processor" },
  LoadMediaPipeFaceLandmarker: { model_name: "processor" },
  SAM3DBody_Loader: { model_file: "processor" },

  LoraLoader: { lora_name: "adapter" },
  LoraLoaderModelOnly: { lora_name: "adapter" },
  LoraLoaderBypass: { lora_name: "adapter" },
  LoraLoaderBypassModelOnly: { lora_name: "adapter" },
  LoadLoraModel: { "loras.*.lora_name": "adapter" },
  LoadLoraTextEncoder: { "loras.*.lora_name": "adapter" },
  CreateHookLora: { lora_name: "adapter" },
  CreateHookLoraModelOnly: { lora_name: "adapter" },
  CreateHookModelAsLora: { ckpt_name: "adapter" },
  CreateHookModelAsLoraModelOnly: { ckpt_name: "adapter" },
  ControlNetLoader: { control_net_name: "adapter" },
  DiffControlNetLoader: { control_net_name: "adapter" },
  StyleModelLoader: { style_model_name: "adapter" },
  GLIGENLoader: { gligen_name: "adapter" },
  HypernetworkLoader: { hypernetwork_name: "adapter" },
  ModelPatchLoader: { name: "adapter" },
  PhotoMakerLoader: { photomaker_model_name: "adapter" }
}

/**
 * How the key is made.
 *
 * @since 0.0.4
 * @category models
 */
export interface Config {
  /** The loader inputs that name model files. */
  readonly loaders: Loaders
  /**
   * The tiers whose files make the key. A workflow that loads none of them
   * keys on the heaviest tier it loads; with none listed, every workflow
   * does.
   */
  readonly tiers: ReadonlyArray<Tier>
}

/**
 * The built-in loaders, keyed on the `model` and `encoder` tiers.
 *
 * @since 0.0.4
 * @category defaults
 */
export const defaults: Config = {
  loaders: builtinLoaders,
  tiers: ["model", "encoder"]
}

/**
 * The `Config` the pool and its router make affinity keys with:
 * `defaults` unless a `layer` sets another.
 *
 * @since 0.0.4
 * @category references
 */
export class PoolAffinity extends Context.Reference<Config>("effect-comfy/pool/PoolAffinity", {
  defaultValue: () => defaults
}) {}

/**
 * Options for `make` and `layer`.
 *
 * @since 0.0.4
 * @category models
 */
export interface Options {
  /**
   * Loaders to know besides the built-in ones, such as a custom node's. Each
   * class given replaces the built-in entry of its name, so `{}` makes a
   * built-in class name no file.
   */
  readonly loaders?: Loaders | undefined
  /** The tiers whose files make the key. Default: `["model", "encoder"]`. */
  readonly tiers?: ReadonlyArray<Tier> | undefined
}

/**
 * A `Config` of `options` over `defaults`.
 *
 * @since 0.0.4
 * @category constructors
 */
export const make = (options?: Options): Config => ({
  loaders: { ...builtinLoaders, ...options?.loaders },
  tiers: options?.tiers ?? defaults.tiers
})

/**
 * Sets the `PoolAffinity` the pool and its router read, `make(options)`.
 * Provide it to the layer that builds the pool's handlers.
 *
 * **Example** (Keying on the diffusion model alone, with a custom loader)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { PoolAffinity } from "effect-comfy/pool"
 *
 * const workflow = {
 *   "1": { class_type: "MyTurboLoader", inputs: { weights: "turbo.safetensors" } },
 *   "2": { class_type: "CLIPLoader", inputs: { clip_name: "t5xxl.safetensors", type: "flux" } }
 * }
 *
 * const key = PoolAffinity.workflowKey(workflow).pipe(
 *   Effect.provide(PoolAffinity.layer({ loaders: { MyTurboLoader: { weights: "model" } }, tiers: ["model"] }))
 * )
 * Effect.runSync(key) // => Option.some("model:turbo.safetensors")
 * ```
 *
 * @since 0.0.4
 * @category layers
 */
export const layer = (options?: Options): Layer.Layer<never> => Layer.succeed(PoolAffinity, make(options))

/**
 * The affinity key of `workflow`, by the `PoolAffinity` in context: each file
 * a loader names in a tier the key is made of, as `<tier>:<file>`, sorted and
 * joined with `|`. The same models give the same key, whatever node ids or
 * loader classes the workflow uses. None when no loader it knows names a
 * file. `ComfyRouter.layerConsistentHash` places a write by this key when the
 * call carries none of its own.
 *
 * **Example** (A LoRA and a VAE leave the key of a Flux workflow alone)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { PoolAffinity } from "effect-comfy/pool"
 *
 * const workflow = {
 *   "1": { class_type: "UNETLoader", inputs: { unet_name: "flux.gguf", weight_dtype: "default" } },
 *   "2": { class_type: "DualCLIPLoader", inputs: { clip_name1: "clip_l.st", clip_name2: "t5.st", type: "flux" } },
 *   "3": { class_type: "LoraLoaderModelOnly", inputs: { model: ["1", 0], lora_name: "ink.st", strength_model: 1 } },
 *   "4": { class_type: "VAELoader", inputs: { vae_name: "ae.st" } }
 * }
 *
 * Effect.runSync(PoolAffinity.workflowKey(workflow)) // => Option.some("encoder:clip_l.st|encoder:t5.st|model:flux.gguf")
 * ```
 *
 * @since 0.0.4
 * @category keys
 */
export const workflowKey = (workflow: ApiWorkflow): Effect.Effect<Option.Option<string>> =>
  Effect.map(Effect.service(PoolAffinity), (config) => extractWorkflowAffinity(config, workflow))
