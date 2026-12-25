/**
 * ComfyUI's node classes as `Graph` nodes, written by `comfy codegen`.
 * Run it again rather than editing this file.
 */

import { Graph } from "effect-comfy/graph"

export const CLIPTextEncode = Graph.node("CLIPTextEncode", {
  title: "CLIP Text Encode (Prompt)",
  inputs: {
    text: Graph.string(),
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

export const CheckpointLoaderSimple = Graph.node("CheckpointLoaderSimple", {
  title: "Load Checkpoint",
  inputs: {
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

export const EmptyLatentImage = Graph.node("EmptyLatentImage", {
  title: "Empty Latent Image",
  inputs: {
    width: Graph.int({ default: 1024, min: 16, max: 16384 }),
    height: Graph.int({ default: 1024, min: 16, max: 16384 }),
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

export const KSampler = Graph.node("KSampler", {
  inputs: {
    model: Graph.link("MODEL"),
    seed: Graph.int({ default: 0, min: 0, max: 18446744073709549568, control: true }),
    steps: Graph.int({ default: 20, min: 1, max: 10000 }),
    cfg: Graph.float({ default: 8, min: 0, max: 100 }),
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
    positive: Graph.link("CONDITIONING"),
    negative: Graph.link("CONDITIONING"),
    latent_image: Graph.link("LATENT"),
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

export const LoraLoader = Graph.node("LoraLoader", {
  title: "Load LoRA (Model and CLIP)",
  inputs: {
    model: Graph.link("MODEL"),
    clip: Graph.link("CLIP"),
    lora_name: Graph.file(),
    strength_model: Graph.float({ default: 1, min: -100, max: 100 }),
    strength_clip: Graph.float({ default: 1, min: -100, max: 100 })
  },
  outputs: [
    ["MODEL", "MODEL"],
    ["CLIP", "CLIP"]
  ]
})

export const PreviewImage = Graph.node("PreviewImage", {
  title: "Preview Image",
  inputs: {
    images: Graph.link("IMAGE")
  },
  outputs: [["images", "IMAGE"]]
})

export const SaveImage = Graph.node("SaveImage", {
  title: "Save Image",
  inputs: {
    images: Graph.link("IMAGE"),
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

export const VAEDecode = Graph.node("VAEDecode", {
  title: "VAE Decode",
  inputs: {
    samples: Graph.link("LATENT"),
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
    CLIPTextEncode: "c110b8cf",
    Canny: "2e9794ab",
    CheckpointLoaderSimple: "e3149d0e",
    ControlNetApplyAdvanced: "35254650",
    ControlNetLoader: "d325d518",
    DualCLIPLoader: "3ca6947f",
    EmptyLatentImage: "0a9427ea",
    EmptySD3LatentImage: "1366f322",
    ImageScaleBy: "2532119c",
    ImageUpscaleWithModel: "d4c1293d",
    KSampler: "fd68f5e1",
    LoadImage: "2f4940a4",
    LoraLoader: "f7c8746e",
    PreviewImage: "f226931d",
    SaveImage: "1b15c587",
    UNETLoader: "f0371a4e",
    UpscaleModelLoader: "02092935",
    VAEDecode: "eaab1962",
    VAEEncode: "1028dc27",
    VAELoader: "03208048"
  }
}
