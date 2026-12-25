import type { ModelFile } from "../../src/data/RecipePage.ts"
import type { Api } from "../../src/estimate/settings.ts"

const node = (classType: string, inputs: Api[string]["inputs"]): Api[string] => ({ class_type: classType, inputs })

/** A picture from words, with this file of the model and these settings. */
export const picture = (
  file: string,
  settings: { readonly size?: number; readonly steps?: number; readonly cfg?: number; readonly batch?: number } = {}
): Api => {
  const { batch = 1, cfg = 1, size = 1024, steps = 8 } = settings
  return {
    "1": node("UNETLoader", { unet_name: file, weight_dtype: "default" }),
    "2": node("CLIPLoader", { clip_name: "qwen_3_4b.safetensors", type: "lumina2" }),
    "3": node("VAELoader", { vae_name: "ae.safetensors" }),
    "4": node("CLIPTextEncode", { clip: ["2", 0], text: "a fox" }),
    "5": node("EmptySD3LatentImage", { width: size, height: size, batch_size: batch }),
    "6": node("KSampler", {
      model: ["1", 0],
      positive: ["4", 0],
      negative: ["4", 0],
      latent_image: ["5", 0],
      seed: 1,
      steps,
      cfg,
      sampler_name: "euler",
      scheduler: "simple",
      denoise: 1
    }),
    "7": node("VAEDecode", { samples: ["6", 0], vae: ["3", 0] }),
    "8": node("SaveImage", { images: ["7", 0], filename_prefix: "fox" })
  }
}

const model = (file: string, folder: string, gigabytes: number): ModelFile => ({
  file,
  folder,
  bytes: Math.round(gigabytes * 1e9)
})

const beside = [model("qwen_3_4b.safetensors", "text_encoders", 8.04), model("ae.safetensors", "vae", 0.34)]

export const turbo = {
  whole: {
    task: "image" as const,
    family: "Z-Image-Turbo",
    preferred: 0.5,
    workflow: picture("z_image_turbo_bf16.safetensors"),
    models: [model("z_image_turbo_bf16.safetensors", "diffusion_models", 12.31), ...beside]
  },
  int8: {
    task: "image" as const,
    family: "Z-Image-Turbo",
    preferred: 0.5,
    workflow: picture("z_image_turbo_int8.safetensors"),
    models: [model("z_image_turbo_int8.safetensors", "diffusion_models", 6.155), ...beside]
  }
}

const half = (file: string, from: number, to: number, latent: string): Api => ({
  [`${latent}${from}`]: node("UnetLoaderGGUF", { unet_name: file }),
  [`${latent}${from}s`]: node("KSamplerAdvanced", {
    model: [`${latent}${from}`, 0],
    positive: ["3", 0],
    negative: ["3", 1],
    latent_image: from === 0 ? ["3", 2] : [`${latent}0s`, 0],
    add_noise: "enable",
    noise_seed: 1,
    steps: 4,
    cfg: 1,
    sampler_name: "euler",
    scheduler: "simple",
    start_at_step: from,
    end_at_step: to,
    return_with_leftover_noise: "enable"
  })
})

/** Five seconds of Wan 2.2 14B from a picture at 832 by 480, in four steps, two by each half. */
export const wan = {
  task: "animate" as const,
  family: "Wan2.2",
  preferred: 0.5,
  workflow: {
    "1": node("CLIPLoader", { clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", type: "wan" }),
    "2": node("CLIPTextEncode", { clip: ["1", 0], text: "waves" }),
    "3": node("WanImageToVideo", {
      positive: ["2", 0],
      negative: ["2", 0],
      vae: ["4", 0],
      width: 832,
      height: 480,
      length: 81,
      batch_size: 1
    }),
    "4": node("VAELoader", { vae_name: "wan_2.1_vae.safetensors" }),
    ...half("wan2.2_i2v_high_noise_14B_Q4_K_M.gguf", 0, 2, "h"),
    ...half("wan2.2_i2v_low_noise_14B_Q4_K_M.gguf", 2, 10_000, "h"),
    "8": node("VAEDecode", { samples: ["h2s", 0], vae: ["4", 0] }),
    "9": node("SaveWEBM", { images: ["8", 0] })
  },
  models: [
    model("wan2.2_i2v_high_noise_14B_Q4_K_M.gguf", "diffusion_models", 9.65),
    model("wan2.2_i2v_low_noise_14B_Q4_K_M.gguf", "diffusion_models", 9.65),
    model("umt5_xxl_fp8_e4m3fn_scaled.safetensors", "text_encoders", 6.74),
    model("wan_2.1_vae.safetensors", "vae", 0.25)
  ]
}
