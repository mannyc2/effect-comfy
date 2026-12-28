/**
 * Pictures for whoever has no workflow at hand. Each has its workflow in it,
 * as ComfyUI saves it, with what people's workflows have: nodes all over the
 * place, some that nothing needs, values that don't suit the model, and
 * custom nodes.
 */
import { Array, Effect, FileSystem, Option, Predicate, Record, Schema } from "effect"
import { ApiWorkflow, EditorWorkflow, NodeSpec, PngMetadata } from "effect-comfy/workflow"
import { publish } from "./files.ts"

type Place = readonly [x: number, y: number]

interface Example {
  /** Of the picture in `workflows/examples`. */
  readonly picture: string
  /** What its owner called the file. */
  readonly file: string
  readonly nodes: Readonly<
    Record<string, { readonly at: Place; readonly type: string; readonly inputs: Record<string, unknown> }>
  >
  readonly groups?: ReadonlyArray<{
    readonly title: string
    readonly bounding: readonly [number, number, number, number]
  }>
}

const storm: Example = {
  picture: "storm",
  file: "ComfyUI_00042_.png",
  nodes: {
    "4": { at: [40, 610], type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sd_xl_base_1.0.safetensors" } },
    "10": {
      at: [610, 60],
      type: "LoraLoader",
      inputs: {
        model: ["4", 0],
        clip: ["4", 1],
        lora_name: "linocut_prints_xl.safetensors",
        strength_model: 0.8,
        strength_clip: 0.8
      }
    },
    "6": {
      at: [120, 40],
      type: "CLIPTextEncode",
      inputs: {
        clip: ["10", 1],
        text: "a lighthouse in a storm at night, huge waves, heavy rain, linocut print, teal and ivory"
      }
    },
    "7": { at: [1050, 720], type: "CLIPTextEncode", inputs: { clip: ["10", 1], text: "photo, blurry, text, frame" } },
    "5": { at: [430, 860], type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
    "3": {
      at: [30, 300],
      type: "KSampler",
      inputs: {
        model: ["10", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0],
        seed: 81723,
        steps: 28,
        cfg: 7,
        sampler_name: "dpmpp_2m",
        scheduler: "karras",
        denoise: 1
      }
    },
    "8": { at: [900, 330], type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    "17": { at: [1510, 40], type: "PreviewImage", inputs: { images: ["8", 0] } },
    "13": { at: [560, 420], type: "VAEEncode", inputs: { pixels: ["8", 0], vae: ["4", 2] } },
    "14": {
      at: [1480, 480],
      type: "KSampler",
      inputs: {
        model: ["10", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["13", 0],
        seed: 81723,
        steps: 14,
        cfg: 7,
        sampler_name: "dpmpp_2m",
        scheduler: "karras",
        denoise: 0.45
      }
    },
    "15": { at: [760, 620], type: "VAEDecode", inputs: { samples: ["14", 0], vae: ["4", 2] } },
    "16": { at: [1130, 960], type: "LoadImage", inputs: { image: "old reference.png" } },
    "9": { at: [30, 880], type: "SaveImage", inputs: { images: ["15", 0], filename_prefix: "ComfyUI" } }
  }
}

const tulips: Example = {
  picture: "flowers",
  file: "tulips at dawn.png",
  nodes: {
    "1": {
      at: [700, 20],
      type: "UNETLoader",
      inputs: { unet_name: "z_image_turbo_bf16.safetensors", weight_dtype: "default" }
    },
    "2": {
      at: [30, 60],
      type: "CLIPLoader",
      inputs: { clip_name: "qwen_3_4b.safetensors", type: "lumina2", device: "default" }
    },
    "3": { at: [40, 760], type: "VAELoader", inputs: { vae_name: "ae.safetensors" } },
    "4": { at: [380, 330], type: "ModelSamplingAuraFlow", inputs: { model: ["1", 0], shift: 3 } },
    "5": {
      at: [820, 470],
      type: "CLIPTextEncode",
      inputs: { clip: ["2", 0], text: "a field of tulips at dawn, mist over the meadow, low sun, woodblock print" }
    },
    "6": { at: [30, 470], type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: "people, houses, text" } },
    "7": { at: [1260, 60], type: "EmptySD3LatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
    "8": {
      at: [440, 520],
      type: "KSampler",
      inputs: {
        model: ["4", 0],
        positive: ["5", 0],
        negative: ["6", 0],
        latent_image: ["7", 0],
        seed: 4411,
        steps: 25,
        cfg: 4,
        sampler_name: "res_multistep",
        scheduler: "simple",
        denoise: 1
      }
    },
    "9": { at: [1290, 330], type: "VAEDecode", inputs: { samples: ["8", 0], vae: ["3", 0] } },
    "10": { at: [1270, 520], type: "SaveImage", inputs: { images: ["9", 0], filename_prefix: "tulips" } }
  }
}

const regatta: Example = {
  picture: "sail",
  file: "regatta poster v3.png",
  nodes: {
    "1": { at: [40, 40], type: "CheckpointLoaderSimple", inputs: { ckpt_name: "flux1-dev-fp8.safetensors" } },
    "2": { at: [40, 240], type: "LoadImage", inputs: { image: "harbor sketch.png" } },
    "3": {
      at: [470, 40],
      type: "CLIPTextEncode",
      inputs: { clip: ["1", 1], text: "a sailboat before a huge setting sun, calm sea, travel poster, flat colors" }
    },
    "4": { at: [470, 280], type: "FluxGuidance", inputs: { conditioning: ["3", 0], guidance: 3.5 } },
    "5": { at: [470, 400], type: "ConditioningZeroOut", inputs: { conditioning: ["3", 0] } },
    "6": { at: [430, 640], type: "VAEEncode", inputs: { pixels: ["2", 0], vae: ["1", 2] } },
    "7": { at: [40, 660], type: "Seed (rgthree)", inputs: { seed: 90210 } },
    "8": {
      at: [900, 60],
      type: "KSampler",
      inputs: {
        model: ["1", 0],
        positive: ["4", 0],
        negative: ["5", 0],
        latent_image: ["6", 0],
        seed: ["7", 0],
        steps: 20,
        cfg: 1,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 0.8
      }
    },
    "9": { at: [900, 560], type: "VAEDecode", inputs: { samples: ["8", 0], vae: ["1", 2] } },
    "10": {
      at: [1250, 420],
      type: "ColorMatch",
      inputs: { image_ref: ["2", 0], image_target: ["9", 0], method: "mkl", strength: 0.6 }
    },
    "11": { at: [1250, 60], type: "UpscaleModelLoader", inputs: { model_name: "4x-UltraSharp.pth" } },
    "12": {
      at: [1640, 60],
      type: "UltimateSDUpscale",
      inputs: {
        image: ["10", 0],
        model: ["1", 0],
        positive: ["4", 0],
        negative: ["5", 0],
        vae: ["1", 2],
        upscale_model: ["11", 0],
        upscale_by: 2,
        seed: ["7", 0],
        steps: 12,
        cfg: 1,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 0.25,
        mode_type: "Linear",
        tile_width: 1024,
        tile_height: 1024,
        mask_blur: 8,
        tile_padding: 32,
        seam_fix_mode: "None",
        seam_fix_denoise: 1,
        seam_fix_width: 64,
        seam_fix_mask_blur: 8,
        seam_fix_padding: 16,
        force_uniform_tiles: true,
        tiled_decode: false
      }
    },
    "13": { at: [2080, 60], type: "SaveImage", inputs: { images: ["12", 0], filename_prefix: "regatta" } }
  }
}

interface Custom {
  readonly pack: Readonly<Record<string, string>>
  readonly definition: Schema.Json
}

/** Custom nodes as ComfyUI's `/object_info` tells of them, and the pack that each is from. */
const custom: Readonly<Record<string, Custom>> = {
  "Seed (rgthree)": {
    pack: { cnr_id: "rgthree-comfy", ver: "1.0.2512111955" },
    definition: {
      name: "Seed (rgthree)",
      display_name: "Seed (rgthree)",
      category: "rgthree",
      output_node: false,
      input: { required: { seed: ["INT", { default: 0, min: -1125899906842624, max: 1125899906842624 }] } },
      output: ["INT"],
      output_name: ["SEED"],
      output_is_list: [false]
    }
  },
  ColorMatch: {
    pack: { cnr_id: "comfyui-kjnodes", ver: "1.2.1" },
    definition: {
      name: "ColorMatch",
      display_name: "Color Match",
      category: "KJNodes/image",
      output_node: false,
      input: {
        required: {
          image_ref: ["IMAGE"],
          image_target: ["IMAGE"],
          method: [["mkl", "hm", "reinhard", "mvgd", "hm-mvgd-hm", "hm-mkl-hm"], { default: "mkl" }]
        },
        optional: { strength: ["FLOAT", { default: 1, min: 0, max: 10, step: 0.01 }] }
      },
      output: ["IMAGE"],
      output_name: ["image"],
      output_is_list: [false]
    }
  },
  UltimateSDUpscale: {
    pack: { cnr_id: "comfyui_ultimatesdupscale", ver: "1.6.0" },
    definition: {
      name: "UltimateSDUpscale",
      display_name: "Ultimate SD Upscale",
      category: "image/upscaling",
      output_node: false,
      input: {
        required: {
          image: ["IMAGE"],
          model: ["MODEL"],
          positive: ["CONDITIONING"],
          negative: ["CONDITIONING"],
          vae: ["VAE"],
          upscale_by: ["FLOAT", { default: 2, min: 0.05, max: 4, step: 0.05 }],
          seed: ["INT", { default: 0, min: 0, max: 2 ** 64 }],
          steps: ["INT", { default: 20, min: 1, max: 10000 }],
          cfg: ["FLOAT", { default: 8, min: 0, max: 100 }],
          sampler_name: [["euler", "dpmpp_2m"]],
          scheduler: [["simple", "karras"]],
          denoise: ["FLOAT", { default: 0.2, min: 0, max: 1, step: 0.01 }],
          upscale_model: ["UPSCALE_MODEL"],
          mode_type: [["Linear", "Chess", "None"]],
          tile_width: ["INT", { default: 512, min: 64, max: 8192, step: 8 }],
          tile_height: ["INT", { default: 512, min: 64, max: 8192, step: 8 }],
          mask_blur: ["INT", { default: 8, min: 0, max: 64 }],
          tile_padding: ["INT", { default: 32, min: 0, max: 8192, step: 8 }],
          seam_fix_mode: [["None", "Band Pass", "Half Tile", "Half Tile + Intersections"]],
          seam_fix_denoise: ["FLOAT", { default: 1, min: 0, max: 1, step: 0.01 }],
          seam_fix_width: ["INT", { default: 64, min: 0, max: 8192, step: 8 }],
          seam_fix_mask_blur: ["INT", { default: 8, min: 0, max: 64 }],
          seam_fix_padding: ["INT", { default: 16, min: 0, max: 8192, step: 8 }],
          force_uniform_tiles: ["BOOLEAN", { default: true }],
          tiled_decode: ["BOOLEAN", { default: false }]
        }
      },
      output: ["IMAGE"],
      output_name: ["IMAGE"],
      output_is_list: [false]
    }
  }
}

const written = Effect.fnUntraced(function* (
  { file, groups = [], nodes, picture }: Example,
  known: NodeSpec.ObjectInfo
) {
  const fs = yield* FileSystem.FileSystem
  const added = yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(
    Record.map(custom, ({ definition }) => definition)
  )
  const prompt = yield* Schema.decodeEffect(ApiWorkflow.ApiWorkflow)(
    Record.map(nodes, ({ inputs, type }) => ({ class_type: type, inputs }))
  )
  const laidOut = yield* EditorWorkflow.fromApi(prompt, NodeSpec.fromObjectInfo({ ...known, ...added }), {
    nodeIds: "keep"
  })
  const workflow = {
    ...laidOut,
    groups: Array.map(groups, (group, id) => ({ id, color: "#3f789e", font_size: 24, flags: {}, ...group })),
    nodes: Array.map(laidOut.nodes, (node) => ({
      ...node,
      pos: Option.match(Record.get(nodes, `${node.id}`), { onNone: () => node.pos, onSome: ({ at }) => at }),
      properties: {
        ...(Predicate.isObject(node.properties) ? node.properties : {}),
        ...Option.match(Record.get(custom, node.type), {
          onNone: () => ({ cnr_id: "comfy-core" }),
          onSome: ({ pack }) => pack
        })
      }
    }))
  }
  const bytes = yield* fs.readFile(`workflows/examples/${picture}.png`)
  yield* publish(`examples/${file}`, yield* PngMetadata.embed(bytes, { prompt, workflow }))
})

export const writeExamples = Effect.fnUntraced(function* (known: NodeSpec.ObjectInfo) {
  yield* Effect.forEach([storm, tulips, regatta], (example) => written(example, known), { discard: true })
})
