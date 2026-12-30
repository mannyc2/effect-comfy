/**
 * Workflows and in-ComfyUI text encoders for the four picture-test models
 * (`krea-2`, `moss-image`, `flux-3-klein`, `qwen-image-2-1`), matching the
 * ComfyUI 0.48.0 templates.
 */
import { Schema } from "effect"
import type { LanguageModel, Model, Skill } from "effect/ai"
import { type ComfyClient, ComfyLanguageModel } from "effect-comfy"
import * as Skills from "effect-comfy/skills"
import type { ApiWorkflow } from "effect-comfy/workflow"

export const ModelId = Schema.Literals(["krea-2", "moss-image", "flux-3-klein", "qwen-image-2-1"])
export type ModelId = typeof ModelId.Type

export interface Size {
  readonly width: number
  readonly height: number
}

export interface TargetModel {
  readonly id: ModelId
  readonly skill: Skill.Skill
  readonly draw: (text: string, size: Size, seed: number) => ApiWorkflow.ApiWorkflow
  readonly comfyRewriter: Model.Model<"comfyui", LanguageModel.LanguageModel, ComfyClient.ComfyClient>
}

const standardDraw =
  (options: {
    readonly unet: string
    readonly clip: string
    readonly clipType: string
    readonly vae: string
    readonly latentNode: "EmptyLatentImage" | "EmptyFlux2LatentImage"
    readonly steps: number
    readonly cfg: number
    readonly sampler: string
    readonly prefix: string
  }) =>
  (text: string, { height, width }: Size, seed: number): ApiWorkflow.ApiWorkflow => ({
    model: { class_type: "UNETLoader", inputs: { unet_name: options.unet, weight_dtype: "default" } },
    clip: { class_type: "CLIPLoader", inputs: { clip_name: options.clip, type: options.clipType } },
    vae: { class_type: "VAELoader", inputs: { vae_name: options.vae } },
    text: { class_type: "CLIPTextEncode", inputs: { text, clip: ["clip", 0] } },
    nothing: { class_type: "ConditioningZeroOut", inputs: { conditioning: ["text", 0] } },
    empty: { class_type: options.latentNode, inputs: { width, height, batch_size: 1 } },
    sample: {
      class_type: "KSampler",
      inputs: {
        seed,
        steps: options.steps,
        cfg: options.cfg,
        sampler_name: options.sampler,
        scheduler: "simple",
        denoise: 1,
        model: ["model", 0],
        positive: ["text", 0],
        negative: ["nothing", 0],
        latent_image: ["empty", 0]
      }
    },
    decode: { class_type: "VAEDecode", inputs: { samples: ["sample", 0], vae: ["vae", 0] } },
    save: { class_type: "SaveImage", inputs: { images: ["decode", 0], filename_prefix: options.prefix } }
  })

export const models: Readonly<Record<ModelId, TargetModel>> = {
  "krea-2": {
    id: "krea-2",
    skill: Skills.krea2,
    draw: standardDraw({
      unet: "krea2_turbo_fp8_scaled.safetensors",
      clip: "qwen3vl_4b_fp8_scaled.safetensors",
      clipType: "krea2",
      vae: "qwen_image_vae.safetensors",
      latentNode: "EmptyLatentImage",
      steps: 8,
      cfg: 1,
      sampler: "euler",
      prefix: "bench-krea2"
    }),
    comfyRewriter: ComfyLanguageModel.model("qwen3vl_4b_fp8_scaled.safetensors", {
      type: "krea2",
      thinking: true,
      maxLength: 1024,
      temperature: 0.7,
      topK: 64,
      topP: 0.95,
      minP: 0.05,
      repetitionPenalty: 1.05,
      presencePenalty: 0
    })
  },
  "moss-image": {
    id: "moss-image",
    skill: Skills.mossImage,
    draw: standardDraw({
      unet: "moss_image_sft_int8_convrot.safetensors",
      clip: "qwen3.5_9b_w4a8_gptq.safetensors",
      clipType: "moss_image",
      vae: "flux2-vae_small.safetensors",
      latentNode: "EmptyFlux2LatentImage",
      steps: 25,
      cfg: 2.5,
      sampler: "er_sde",
      prefix: "bench-moss"
    }),
    comfyRewriter: ComfyLanguageModel.model("qwen3.5_9b_w4a8_gptq.safetensors", {
      type: "moss_image",
      thinking: false,
      maxLength: 4096,
      temperature: 0.7,
      topK: 64,
      topP: 0.95,
      minP: 0.05,
      repetitionPenalty: 1,
      presencePenalty: 0
    })
  },
  "flux-3-klein": {
    id: "flux-3-klein",
    skill: Skills.flux3Klein,
    draw: standardDraw({
      unet: "flux3-image-klein-base-int8-convrot.safetensors",
      clip: "qwen3vl_4b_int8_convrot.safetensors",
      clipType: "flux3",
      vae: "flux2-vae.safetensors",
      latentNode: "EmptyFlux2LatentImage",
      steps: 15,
      cfg: 1,
      sampler: "er_sde",
      prefix: "bench-flux3"
    }),
    comfyRewriter: ComfyLanguageModel.model("qwen3.5_9b_flux3_prompt_upsampler_w4a8.safetensors", {
      type: "flux3",
      thinking: false,
      maxLength: 3584,
      temperature: 1,
      topK: 1,
      topP: 0.95,
      minP: 0,
      repetitionPenalty: 1,
      presencePenalty: 1.5
    })
  },
  "qwen-image-2-1": {
    id: "qwen-image-2-1",
    skill: Skills.qwenImage21,
    draw: standardDraw({
      unet: "qwen_image_2.1_int8_convrot.safetensors",
      clip: "qwen3vl_8b_int8_convrot.safetensors",
      clipType: "qwen_image",
      vae: "qwen_image_2.1_vae_bf16.safetensors",
      latentNode: "EmptyLatentImage",
      steps: 25,
      cfg: 1,
      sampler: "euler",
      prefix: "bench-qwen21"
    }),
    comfyRewriter: ComfyLanguageModel.model("qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors", {
      type: "stable_diffusion",
      thinking: true,
      maxLength: 4096,
      temperature: 1,
      topK: 20,
      topP: 0.95,
      minP: 0,
      repetitionPenalty: 1,
      presencePenalty: 1.5
    })
  }
}
