/**
 * ComfyUI's node classes as `Graph` nodes, written by `comfy codegen`.
 * Run it again rather than editing this file.
 */

import { Graph } from "effect-comfy/graph"

/** Encodes a text prompt using a CLIP model into an embedding that can be used to guide the diffusion model towards generating specific images. */
export const CLIPTextEncode = Graph.node("CLIPTextEncode", {
  title: "CLIP Text Encode (Prompt)",
  inputs: {
    /** The text to be encoded. */
    text: Graph.string(),
    /** The CLIP model used for encoding the text. */
    clip: Graph.link("CLIP")
  },
  outputs: [["CONDITIONING", "CONDITIONING"]]
})

export const Canny = Graph.node("Canny", {
  title: "Detect Edges (Canny)",
  inputs: {
    image: Graph.link("IMAGE"),
    low_threshold: Graph.float({ default: 0.4, min: 0.01, max: 0.99 }),
    high_threshold: Graph.float({ default: 0.8, min: 0.01, max: 0.99 })
  },
  outputs: [["IMAGE", "IMAGE"]]
})

/** Loads a diffusion model checkpoint, diffusion models are used to denoise latents. */
export const CheckpointLoaderSimple = Graph.node("CheckpointLoaderSimple", {
  title: "Load Checkpoint",
  inputs: {
    /** The name of the checkpoint (model) to load. */
    ckpt_name: Graph.file()
  },
  outputs: [
    ["MODEL", "MODEL"],
    ["CLIP", "CLIP"],
    ["VAE", "VAE"]
  ]
})

export const ControlNetApplyAdvanced = Graph.node("ControlNetApplyAdvanced", {
  title: "Apply ControlNet",
  inputs: {
    positive: Graph.link("CONDITIONING"),
    negative: Graph.link("CONDITIONING"),
    control_net: Graph.link("CONTROL_NET"),
    image: Graph.link("IMAGE"),
    strength: Graph.float({ default: 1, min: 0, max: 10 }),
    start_percent: Graph.float({ default: 0, min: 0, max: 1 }),
    end_percent: Graph.float({ default: 1, min: 0, max: 1 }),
    vae: Graph.optional(Graph.link("VAE"))
  },
  outputs: [
    ["positive", "CONDITIONING"],
    ["negative", "CONDITIONING"]
  ]
})

export const ControlNetLoader = Graph.node("ControlNetLoader", {
  title: "Load ControlNet Model",
  inputs: {
    control_net_name: Graph.file()
  },
  outputs: [["CONTROL_NET", "CONTROL_NET"]]
})

/**
 * Recipes:
 * sdxl: clip-l, clip-g
 * sd3: clip-l, clip-g / clip-l, t5 / clip-g, t5
 * flux: clip-l, t5
 * hidream: at least one of t5 or llama, recommended t5 and llama
 * hunyuan_image: qwen2.5vl 7b and byt5 small
 * newbie: gemma-3-4b-it, jina clip v2
 */
export const DualCLIPLoader = Graph.node("DualCLIPLoader", {
  title: "Load CLIP (Dual)",
  inputs: {
    clip_name1: Graph.file(),
    clip_name2: Graph.file(),
    type: Graph.combo(
      [
        "sdxl",
        "sd3",
        "flux",
        "hunyuan_video",
        "hidream",
        "hunyuan_image",
        "hunyuan_video_15",
        "kandinsky5",
        "kandinsky5_image",
        "ltxv",
        "newbie",
        "ace"
      ],
      { default: "sdxl" }
    ),
    device: Graph.optional(Graph.combo(["default", "cpu"], { default: "default" }))
  },
  outputs: [["CLIP", "CLIP"]]
})

/** Create a new batch of empty latent images to be denoised via sampling. */
export const EmptyLatentImage = Graph.node("EmptyLatentImage", {
  title: "Empty Latent Image",
  inputs: {
    /** The width of the latent images in pixels. */
    width: Graph.int({ default: 1024, min: 16, max: 16384 }),
    /** The height of the latent images in pixels. */
    height: Graph.int({ default: 1024, min: 16, max: 16384 }),
    /** The number of latent images in the batch. */
    batch_size: Graph.int({ default: 1, min: 1, max: 4096 })
  },
  outputs: [["LATENT", "LATENT"]]
})

export const EmptySD3LatentImage = Graph.node("EmptySD3LatentImage", {
  inputs: {
    width: Graph.int({ default: 1024, min: 16, max: 16384 }),
    height: Graph.int({ default: 1024, min: 16, max: 16384 }),
    batch_size: Graph.int({ default: 1, min: 1, max: 4096 })
  },
  outputs: [["LATENT", "LATENT"]]
})

export const ImageScaleBy = Graph.node("ImageScaleBy", {
  title: "Upscale Image By",
  inputs: {
    image: Graph.link("IMAGE"),
    upscale_method: Graph.combo(["nearest-exact", "bilinear", "area", "bicubic", "lanczos"], {
      default: "nearest-exact"
    }),
    scale_by: Graph.float({ default: 1, min: 0.01, max: 8 })
  },
  outputs: [["IMAGE", "IMAGE"]]
})

export const ImageUpscaleWithModel = Graph.node("ImageUpscaleWithModel", {
  title: "Upscale Image (using Model)",
  inputs: {
    upscale_model: Graph.link("UPSCALE_MODEL"),
    image: Graph.link("IMAGE")
  },
  outputs: [["IMAGE", "IMAGE"]]
})

/** Uses the provided model, positive and negative conditioning to denoise the latent image. */
export const KSampler = Graph.node("KSampler", {
  inputs: {
    /** The model used for denoising the input latent. */
    model: Graph.link("MODEL"),
    /** The random seed used for creating the noise. */
    seed: Graph.int({ default: 0, min: 0, max: 18446744073709549568, control: true }),
    /** The number of steps used in the denoising process. */
    steps: Graph.int({ default: 20, min: 1, max: 10000 }),
    /** The Classifier-Free Guidance scale balances creativity and adherence to the prompt. Higher values result in images more closely matching the prompt however too high values will negatively impact quality. */
    cfg: Graph.float({ default: 8, min: 0, max: 100 }),
    /** The algorithm used when sampling, this can affect the quality, speed, and style of the generated output. */
    sampler_name: Graph.combo(
      [
        "euler",
        "euler_cfg_pp",
        "euler_ancestral",
        "euler_ancestral_cfg_pp",
        "heun",
        "heunpp2",
        "exp_heun_2_x0",
        "exp_heun_2_x0_sde",
        "dpm_2",
        "dpm_2_ancestral",
        "lms",
        "dpm_fast",
        "dpm_adaptive",
        "dpmpp_2s_ancestral",
        "dpmpp_2s_ancestral_cfg_pp",
        "dpmpp_sde",
        "dpmpp_sde_gpu",
        "dpmpp_2m",
        "dpmpp_2m_cfg_pp",
        "dpmpp_2m_sde",
        "dpmpp_2m_sde_gpu",
        "dpmpp_2m_sde_heun",
        "dpmpp_2m_sde_heun_gpu",
        "dpmpp_3m_sde",
        "dpmpp_3m_sde_gpu",
        "ddpm",
        "lcm",
        "ipndm",
        "ipndm_v",
        "deis",
        "cfgpp_ud10_ab",
        "res_multistep",
        "res_multistep_cfg_pp",
        "res_multistep_ancestral",
        "res_multistep_ancestral_cfg_pp",
        "gradient_estimation",
        "gradient_estimation_cfg_pp",
        "er_sde",
        "seeds_2",
        "seeds_3",
        "sa_solver",
        "sa_solver_pece",
        "ddim",
        "uni_pc",
        "uni_pc_bh2"
      ],
      { default: "euler" }
    ),
    /** The scheduler controls how noise is gradually removed to form the image. */
    scheduler: Graph.combo(
      [
        "simple",
        "sgm_uniform",
        "karras",
        "exponential",
        "ddim_uniform",
        "beta",
        "normal",
        "linear_quadratic",
        "kl_optimal"
      ],
      { default: "simple" }
    ),
    /** The conditioning describing the attributes you want to include in the image. */
    positive: Graph.link("CONDITIONING"),
    /** The conditioning describing the attributes you want to exclude from the image. */
    negative: Graph.link("CONDITIONING"),
    /** The latent image to denoise. */
    latent_image: Graph.link("LATENT"),
    /** The amount of denoising applied, lower values will maintain the structure of the initial image allowing for image to image sampling. */
    denoise: Graph.float({ default: 1, min: 0, max: 1 })
  },
  outputs: [["LATENT", "LATENT"]]
})

export const LoadImage = Graph.node("LoadImage", {
  title: "Load Image",
  inputs: {
    image: Graph.file({ upload: "image" })
  },
  outputs: [
    ["IMAGE", "IMAGE"],
    ["MASK", "MASK"]
  ]
})

/** This LoRA loader is used to modify both diffusion and CLIP models, altering the way in which latents are denoised such as applying styles. Multiple LoRA nodes can be linked together. */
export const LoraLoader = Graph.node("LoraLoader", {
  title: "Load LoRA (Model and CLIP)",
  inputs: {
    /** The diffusion model the LoRA will be applied to. */
    model: Graph.link("MODEL"),
    /** The CLIP model the LoRA will be applied to. */
    clip: Graph.link("CLIP"),
    /** The name of the LoRA. */
    lora_name: Graph.file(),
    /** How strongly to modify the diffusion model. This value can be negative. */
    strength_model: Graph.float({ default: 1, min: -100, max: 100 }),
    /** How strongly to modify the CLIP model. This value can be negative. */
    strength_clip: Graph.float({ default: 1, min: -100, max: 100 })
  },
  outputs: [
    ["MODEL", "MODEL"],
    ["CLIP", "CLIP"]
  ]
})

/** Preview the images without saving them to the ComfyUI output directory. */
export const PreviewImage = Graph.node("PreviewImage", {
  title: "Preview Image",
  inputs: {
    images: Graph.link("IMAGE")
  },
  outputs: [["images", "IMAGE"]]
})

/** Saves the input images to your ComfyUI output directory. */
export const SaveImage = Graph.node("SaveImage", {
  title: "Save Image",
  inputs: {
    /** The images to save. */
    images: Graph.link("IMAGE"),
    /** The prefix for the file to save. This may include formatting information such as %date:yyyy-MM-dd% or %Empty Latent Image.width% to include values from nodes. */
    filename_prefix: Graph.string({ default: "ComfyUI" })
  },
  outputs: [["images", "IMAGE"]]
})

export const UNETLoader = Graph.node("UNETLoader", {
  title: "Load Diffusion Model",
  inputs: {
    unet_name: Graph.file(),
    weight_dtype: Graph.combo(["default", "fp8_e4m3fn", "fp8_e4m3fn_fast", "fp8_e5m2"], { default: "default" })
  },
  outputs: [["MODEL", "MODEL"]]
})

export const UpscaleModelLoader = Graph.node("UpscaleModelLoader", {
  title: "Load Upscale Model",
  inputs: {
    model_name: Graph.file()
  },
  outputs: [["UPSCALE_MODEL", "UPSCALE_MODEL"]]
})

/** Decodes latent images back into pixel space images. */
export const VAEDecode = Graph.node("VAEDecode", {
  title: "VAE Decode",
  inputs: {
    /** The latent to be decoded. */
    samples: Graph.link("LATENT"),
    /** The VAE model used for decoding the latent. */
    vae: Graph.link("VAE")
  },
  outputs: [["IMAGE", "IMAGE"]]
})

export const VAEEncode = Graph.node("VAEEncode", {
  title: "VAE Encode",
  inputs: {
    pixels: Graph.link("IMAGE"),
    vae: Graph.link("VAE")
  },
  outputs: [["LATENT", "LATENT"]]
})

export const VAELoader = Graph.node("VAELoader", {
  title: "Load VAE",
  inputs: {
    vae_name: Graph.file()
  },
  outputs: [["VAE", "VAE"]]
})

/**
 * What this file was generated from. `comfy codegen --check` compares the
 * hashes with the server's node classes.
 */
export const generatedFrom = {
  comfyui: "0.48.0",
  hashes: {
    CLIPTextEncode: "d331afac",
    Canny: "2e9794ab",
    CheckpointLoaderSimple: "d019fb18",
    ControlNetApplyAdvanced: "35254650",
    ControlNetLoader: "d325d518",
    DualCLIPLoader: "1695a578",
    EmptyLatentImage: "e38b0be1",
    EmptySD3LatentImage: "1366f322",
    ImageScaleBy: "2532119c",
    ImageUpscaleWithModel: "d4c1293d",
    KSampler: "069e92af",
    LoadImage: "2f4940a4",
    LoraLoader: "346eda0e",
    PreviewImage: "d61fca9e",
    SaveImage: "d0bf982e",
    UNETLoader: "f0371a4e",
    UpscaleModelLoader: "02092935",
    VAEDecode: "d64279ab",
    VAEEncode: "1028dc27",
    VAELoader: "03208048"
  }
}
