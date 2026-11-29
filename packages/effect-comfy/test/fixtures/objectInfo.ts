/**
 * Node definitions as `GET /object_info` sends them, written by hand from
 * ComfyUI 0.46.0's `nodes.py` and `comfy_api/latest/_io.py`, trimmed to what
 * the tests need. `ExampleDynamic` is made up, to cover a V3 dynamic input.
 *
 * Kept as raw JSON-shaped values: tests decode them with
 * `ComfySchema.NodeDefinition`, as the client does.
 */
export const objectInfo: Record<string, unknown> = {
  CheckpointLoaderSimple: {
    name: "CheckpointLoaderSimple",
    display_name: "Load Checkpoint",
    description: "Fixture text: reads a checkpoint file.",
    category: "loaders",
    python_module: "nodes",
    output_node: false,
    input: {
      required: {
        ckpt_name: [
          ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"],
          { tooltip: "Fixture text: which checkpoint file." }
        ]
      }
    },
    input_order: { required: ["ckpt_name"] },
    output: ["MODEL", "CLIP", "VAE"],
    output_is_list: [false, false, false],
    output_name: ["MODEL", "CLIP", "VAE"]
  },
  CLIPTextEncode: {
    name: "CLIPTextEncode",
    display_name: "CLIP Text Encode (Prompt)",
    category: "conditioning",
    python_module: "nodes",
    output_node: false,
    input: {
      required: {
        text: ["STRING", { multiline: true, dynamicPrompts: true }],
        clip: ["CLIP", { tooltip: "Fixture text: the text encoder." }]
      }
    },
    input_order: { required: ["text", "clip"] },
    output: ["CONDITIONING"],
    output_is_list: [false],
    output_name: ["CONDITIONING"]
  },
  EmptyLatentImage: {
    name: "EmptyLatentImage",
    display_name: "Empty Latent Image",
    category: "latent",
    python_module: "nodes",
    output_node: false,
    input: {
      required: {
        width: ["INT", { default: 512, min: 16, max: 16384, step: 8 }],
        height: ["INT", { default: 512, min: 16, max: 16384, step: 8 }],
        batch_size: ["INT", { default: 1, min: 1, max: 4096 }]
      }
    },
    input_order: { required: ["width", "height", "batch_size"] },
    output: ["LATENT"],
    output_is_list: [false],
    output_name: ["LATENT"]
  },
  KSampler: {
    name: "KSampler",
    display_name: "KSampler",
    category: "sampling",
    python_module: "nodes",
    output_node: false,
    input: {
      required: {
        model: ["MODEL"],
        seed: ["INT", { default: 0, min: 0, max: 18446744073709552000, control_after_generate: true }],
        steps: ["INT", { default: 20, min: 1, max: 10000 }],
        cfg: ["FLOAT", { default: 8, min: 0, max: 100, step: 0.1, round: 0.01 }],
        sampler_name: [["euler", "euler_ancestral", "dpmpp_2m"]],
        scheduler: [["normal", "karras"]],
        positive: ["CONDITIONING"],
        negative: ["CONDITIONING"],
        latent_image: ["LATENT"],
        denoise: ["FLOAT", { default: 1, min: 0, max: 1, step: 0.01 }]
      }
    },
    input_order: {
      required: [
        "model",
        "seed",
        "steps",
        "cfg",
        "sampler_name",
        "scheduler",
        "positive",
        "negative",
        "latent_image",
        "denoise"
      ]
    },
    output: ["LATENT"],
    output_is_list: [false],
    output_name: ["LATENT"]
  },
  VAEDecode: {
    name: "VAEDecode",
    display_name: "VAE Decode",
    category: "latent",
    python_module: "nodes",
    output_node: false,
    input: { required: { samples: ["LATENT"], vae: ["VAE"] } },
    input_order: { required: ["samples", "vae"] },
    output: ["IMAGE"],
    output_is_list: [false],
    output_name: ["IMAGE"]
  },
  SaveImage: {
    name: "SaveImage",
    display_name: "Save Image",
    category: "image",
    python_module: "nodes",
    output_node: true,
    input: {
      required: {
        images: ["IMAGE"],
        filename_prefix: ["STRING", { default: "ComfyUI" }]
      },
      hidden: { prompt: "PROMPT", extra_pnginfo: "EXTRA_PNGINFO" }
    },
    input_order: { required: ["images", "filename_prefix"], hidden: ["prompt", "extra_pnginfo"] },
    output: [],
    output_is_list: [],
    output_name: []
  },
  LoadImage: {
    name: "LoadImage",
    display_name: "Load Image",
    category: "image",
    python_module: "nodes",
    output_node: false,
    input: { required: { image: [["cat.png", "dog.png"], { image_upload: true }] } },
    input_order: { required: ["image"] },
    output: ["IMAGE", "MASK"],
    output_is_list: [false, false],
    output_name: ["IMAGE", "MASK"]
  },
  // A V3 node: `COMBO` with `options`, `null` for unset fields, hidden
  // inputs as one-element arrays.
  ImageScaleBy: {
    name: "ImageScaleBy",
    display_name: "Upscale Image By",
    description: "",
    category: "image/upscaling",
    python_module: "comfy_extras.nodes_images",
    output_node: false,
    search_aliases: null,
    price_badge: null,
    input: {
      required: {
        image: ["IMAGE", {}],
        upscale_method: [
          "COMBO",
          { options: ["nearest-exact", "bilinear", "area"], multiselect: false, default: "bilinear" }
        ],
        scale_by: ["FLOAT", { default: 1, min: 0.01, max: 8, step: 0.01, tooltip: null, display: "number" }]
      },
      optional: {
        mask: ["MASK", { tooltip: "Fixture text: an optional mask.", lazy: null, rawLink: null }],
        sharpen: ["BOOLEAN", { default: false }]
      },
      hidden: { unique_id: ["UNIQUE_ID"] }
    },
    input_order: { required: ["image", "upscale_method", "scale_by"], optional: ["mask", "sharpen"] },
    output: ["IMAGE"],
    output_is_list: [false],
    output_name: ["IMAGE"],
    output_tooltips: [null]
  },
  ExampleDynamic: {
    name: "ExampleDynamic",
    display_name: null,
    category: null,
    python_module: "custom_nodes.example",
    output_node: null,
    input: {
      required: {
        values: ["COMFY_AUTOGROW_V3", { template: {} }],
        either: ["IMAGE,MASK"],
        anything: ["*"]
      },
      optional: null
    },
    input_order: null,
    output: [["a", "b"]],
    output_is_list: null,
    output_name: null
  }
}
