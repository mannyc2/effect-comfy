/**
 * Sample ComfyUI data, the data `FakeComfy` serves: node definitions as
 * `GET /object_info` sends them, workflows in the API format that use them,
 * the same workflows in the editor's format with what they convert to, and
 * PNG files built from chunks, the way ComfyUI stores a workflow in an image.
 *
 * Written by hand from what ComfyUI sends and saves, not taken from a real
 * ComfyUI, and trimmed to the keys this library reads plus a few it keeps
 * (`pos`, `size`).
 *
 * @since 0.0.0
 */
import { Array } from "effect"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
import type { EditorWorkflow } from "../workflow/EditorWorkflow.ts"

// -----------------------------------------------------------------------------
// Node classes
// -----------------------------------------------------------------------------

/**
 * Node definitions as `GET /object_info` sends them, written by hand from
 * ComfyUI 0.46.0's `nodes.py` and `comfy_api/latest/_io.py` and trimmed. The
 * descriptions and tooltips are made up, and so is `ExampleDynamic`, a V3
 * dynamic input. Raw JSON-shaped values: decode them with
 * `NodeSpec.ObjectInfo`, as the client does.
 *
 * @since 0.0.0
 * @category node classes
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
        // ComfyUI sends 2^64 - 1 (0xffffffffffffffff), which JSON reads as 2^64.
        seed: ["INT", { default: 0, min: 0, max: 18446744073709551616, control_after_generate: true }],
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

// -----------------------------------------------------------------------------
// API format
// -----------------------------------------------------------------------------

/**
 * ComfyUI's default text-to-image workflow, as Export (API) writes it.
 *
 * @since 0.0.0
 * @category api format
 */
export const txt2img: ApiWorkflow = {
  "3": {
    class_type: "KSampler",
    inputs: {
      seed: 156680208700286,
      steps: 20,
      cfg: 8,
      sampler_name: "euler",
      scheduler: "normal",
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      negative: ["7", 0],
      latent_image: ["5", 0]
    },
    _meta: { title: "KSampler" }
  },
  "4": {
    class_type: "CheckpointLoaderSimple",
    inputs: { ckpt_name: "v1-5-pruned-emaonly.safetensors" },
    _meta: { title: "Load Checkpoint" }
  },
  "5": {
    class_type: "EmptyLatentImage",
    inputs: { width: 512, height: 512, batch_size: 1 },
    _meta: { title: "Empty Latent Image" }
  },
  "6": {
    class_type: "CLIPTextEncode",
    inputs: { text: "a cat in a hat", clip: ["4", 1] },
    _meta: { title: "Positive" }
  },
  "7": {
    class_type: "CLIPTextEncode",
    inputs: { text: "blurry", clip: ["4", 1] },
    _meta: { title: "Negative" }
  },
  "8": {
    class_type: "VAEDecode",
    inputs: { samples: ["3", 0], vae: ["4", 2] },
    _meta: { title: "VAE Decode" }
  },
  "9": {
    class_type: "SaveImage",
    inputs: { filename_prefix: "ComfyUI", images: ["8", 0] },
    _meta: { title: "Save Image", cnr_id: "comfy-core" }
  }
}

/**
 * Loads an image and saves it scaled, for uploads and optional inputs.
 *
 * @since 0.0.0
 * @category api format
 */
export const upscale: ApiWorkflow = {
  "1": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Photo" } },
  "2": {
    class_type: "ImageScaleBy",
    inputs: { image: ["1", 0], upscale_method: "area", scale_by: 2 },
    _meta: { title: "Upscale" }
  },
  "3": { class_type: "SaveImage", inputs: { images: ["2", 0], filename_prefix: "big" }, _meta: { title: "Big" } },
  "4": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "small" }, _meta: { title: "Small" } }
}

// -----------------------------------------------------------------------------
// Editor format
// -----------------------------------------------------------------------------

/**
 * The default text-to-image workflow as File > Save writes it (version 0.4,
 * links as tuples). Converts to `txt2img` .
 *
 * @since 0.0.0
 * @category editor format
 */
export const txt2imgEditor: EditorWorkflow = {
  version: 0.4,
  last_node_id: 9,
  last_link_id: 9,
  nodes: [
    {
      id: 3,
      type: "KSampler",
      pos: [863, 186],
      size: [315, 262],
      mode: 0,
      inputs: [
        { name: "model", type: "MODEL", link: 1 },
        { name: "positive", type: "CONDITIONING", link: 2 },
        { name: "negative", type: "CONDITIONING", link: 3 },
        { name: "latent_image", type: "LATENT", link: 4 },
        { name: "seed", type: "INT", widget: { name: "seed" }, link: null }
      ],
      outputs: [{ name: "LATENT", type: "LATENT", links: [7] }],
      // The seed, then its "control after generate" choice.
      widgets_values: [156680208700286, "randomize", 20, 8, "euler", "normal", 1]
    },
    {
      id: 4,
      type: "CheckpointLoaderSimple",
      mode: 0,
      outputs: [
        { name: "MODEL", type: "MODEL", links: [1] },
        { name: "CLIP", type: "CLIP", links: [5, 6] },
        { name: "VAE", type: "VAE", links: [8] }
      ],
      widgets_values: ["v1-5-pruned-emaonly.safetensors"]
    },
    {
      id: 5,
      type: "EmptyLatentImage",
      mode: 0,
      outputs: [{ name: "LATENT", type: "LATENT", links: [4] }],
      widgets_values: [512, 512, 1]
    },
    {
      id: 6,
      type: "CLIPTextEncode",
      title: "Positive",
      mode: 0,
      inputs: [{ name: "clip", type: "CLIP", link: 5 }],
      outputs: [{ name: "CONDITIONING", type: "CONDITIONING", links: [2] }],
      widgets_values: ["a cat in a hat"]
    },
    {
      id: 7,
      type: "CLIPTextEncode",
      title: "Negative",
      mode: 0,
      inputs: [{ name: "clip", type: "CLIP", link: 6 }],
      outputs: [{ name: "CONDITIONING", type: "CONDITIONING", links: [3] }],
      widgets_values: ["blurry"]
    },
    {
      id: 8,
      type: "VAEDecode",
      mode: 0,
      inputs: [
        { name: "samples", type: "LATENT", link: 7 },
        { name: "vae", type: "VAE", link: 8 }
      ],
      outputs: [{ name: "IMAGE", type: "IMAGE", links: [9] }],
      widgets_values: []
    },
    {
      id: 9,
      type: "SaveImage",
      mode: 0,
      inputs: [{ name: "images", type: "IMAGE", link: 9 }],
      widgets_values: ["ComfyUI"]
    }
  ],
  links: [
    [1, 4, 0, 3, 0, "MODEL"],
    [2, 6, 0, 3, 1, "CONDITIONING"],
    [3, 7, 0, 3, 2, "CONDITIONING"],
    [4, 5, 0, 3, 3, "LATENT"],
    [5, 4, 1, 6, 0, "CLIP"],
    [6, 4, 1, 7, 0, "CLIP"],
    [7, 3, 0, 8, 0, "LATENT"],
    [8, 4, 2, 8, 1, "VAE"],
    [9, 8, 0, 9, 0, "IMAGE"]
  ],
  groups: [],
  config: {},
  extra: { ds: { scale: 1, offset: [0, 0] } }
}

/**
 * A photo scaled inside a subgraph whose scale is a promoted widget, the
 * subgraph's links as objects (version 1). Converts to `subgraphApi`.
 *
 * @since 0.0.0
 * @category editor format
 */
export const subgraphEditor: EditorWorkflow = {
  version: 0.4,
  last_node_id: 4,
  last_link_id: 2,
  nodes: [
    {
      id: 1,
      type: "LoadImage",
      title: "Photo",
      outputs: [{ name: "IMAGE", type: "IMAGE", links: [1] }],
      // The image, then the upload button's value.
      widgets_values: ["cat.png", "image"]
    },
    {
      id: 2,
      type: "c0ffee00-0000-4000-8000-000000000001",
      title: "Scale",
      inputs: [
        { name: "image", type: "IMAGE", link: 1 },
        { name: "scale", type: "FLOAT", widget: { name: "scale" }, link: null }
      ],
      outputs: [{ name: "IMAGE", type: "IMAGE", links: [2] }],
      // One value per promoted widget.
      widgets_values: [3]
    },
    {
      id: 3,
      type: "SaveImage",
      inputs: [{ name: "images", type: "IMAGE", link: 2 }],
      widgets_values: ["big"]
    }
  ],
  links: [
    [1, 1, 0, 2, 0, "IMAGE"],
    [2, 2, 0, 3, 0, "IMAGE"]
  ],
  definitions: {
    subgraphs: [
      {
        id: "c0ffee00-0000-4000-8000-000000000001",
        name: "Scale",
        inputs: [
          { name: "image", type: "IMAGE" },
          { name: "scale", type: "FLOAT" }
        ],
        outputs: [{ name: "IMAGE", type: "IMAGE" }],
        nodes: [
          {
            id: 4,
            type: "ImageScaleBy",
            inputs: [
              { name: "image", type: "IMAGE", link: 1 },
              { name: "scale_by", type: "FLOAT", widget: { name: "scale_by" }, link: 2 }
            ],
            outputs: [{ name: "IMAGE", type: "IMAGE", links: [3] }],
            widgets_values: ["area", 2, false]
          }
        ],
        links: [
          { id: 1, origin_id: -10, origin_slot: 0, target_id: 4, target_slot: 0, type: "IMAGE" },
          { id: 2, origin_id: -10, origin_slot: 1, target_id: 4, target_slot: 1, type: "FLOAT" },
          { id: 3, origin_id: 4, origin_slot: 0, target_id: -20, target_slot: 0, type: "IMAGE" }
        ]
      }
    ]
  }
}

/**
 * What `subgraphEditor` converts to: the inner node's id is `2:4`.
 *
 * @since 0.0.0
 * @category editor format
 */
export const subgraphApi = {
  "1": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Photo" } },
  "2:4": {
    class_type: "ImageScaleBy",
    inputs: { image: ["1", 0], upscale_method: "area", scale_by: 3, sharpen: false },
    _meta: { title: "Upscale Image By" }
  },
  "3": {
    class_type: "SaveImage",
    inputs: { images: ["2:4", 0], filename_prefix: "big" },
    _meta: { title: "Save Image" }
  }
}

/**
 * A subgraph inside a subgraph: the root's node 5 holds node 7, which
 * holds the scaling node 2. Converts to `nestedApi`.
 *
 * @since 0.0.0
 * @category editor format
 */
export const nestedEditor: EditorWorkflow = {
  nodes: [
    {
      id: 1,
      type: "LoadImage",
      outputs: [{ name: "IMAGE", type: "IMAGE", links: [1] }],
      widgets_values: ["dog.png", "image"]
    },
    {
      id: 5,
      type: "outer",
      inputs: [{ name: "image", type: "IMAGE", link: 1 }],
      outputs: [{ name: "IMAGE", type: "IMAGE", links: [2] }]
    },
    {
      id: 9,
      type: "SaveImage",
      inputs: [{ name: "images", type: "IMAGE", link: 2 }],
      widgets_values: ["nested"]
    }
  ],
  links: [
    [1, 1, 0, 5, 0, "IMAGE"],
    [2, 5, 0, 9, 0, "IMAGE"]
  ],
  definitions: {
    subgraphs: [
      {
        id: "outer",
        inputs: [{ name: "image", type: "IMAGE" }],
        outputs: [{ name: "IMAGE", type: "IMAGE" }],
        nodes: [
          {
            id: 7,
            type: "inner",
            inputs: [{ name: "image", type: "IMAGE", link: 1 }],
            outputs: [{ name: "IMAGE", type: "IMAGE", links: [2] }]
          }
        ],
        links: [
          { id: 1, origin_id: -10, origin_slot: 0, target_id: 7, target_slot: 0 },
          { id: 2, origin_id: 7, origin_slot: 0, target_id: -20, target_slot: 0 }
        ]
      },
      {
        id: "inner",
        inputs: [{ name: "image", type: "IMAGE" }],
        outputs: [{ name: "IMAGE", type: "IMAGE" }],
        nodes: [
          {
            id: 2,
            type: "ImageScaleBy",
            inputs: [{ name: "image", type: "IMAGE", link: 1 }],
            outputs: [{ name: "IMAGE", type: "IMAGE", links: [2] }],
            widgets_values: ["bilinear", 0.5, true]
          }
        ],
        links: [
          { id: 1, origin_id: -10, origin_slot: 0, target_id: 2, target_slot: 0 },
          { id: 2, origin_id: 2, origin_slot: 0, target_id: -20, target_slot: 0 }
        ]
      }
    ]
  }
}

/**
 * What `nestedEditor` converts to.
 *
 * @since 0.0.0
 * @category editor format
 */
export const nestedApi = {
  "1": { class_type: "LoadImage", inputs: { image: "dog.png" }, _meta: { title: "Load Image" } },
  "5:7:2": {
    class_type: "ImageScaleBy",
    inputs: { image: ["1", 0], upscale_method: "bilinear", scale_by: 0.5, sharpen: true },
    _meta: { title: "Upscale Image By" }
  },
  "9": {
    class_type: "SaveImage",
    inputs: { images: ["5:7:2", 0], filename_prefix: "nested" },
    _meta: { title: "Save Image" }
  }
}

// -----------------------------------------------------------------------------
// PNG files
// -----------------------------------------------------------------------------

const ascii = (text: string) => new TextEncoder().encode(text)

/**
 * One PNG chunk: its length, type and data, and a CRC of zeros, which
 * `PngMetadata` does not check.
 *
 * **Example** (A chunk of one byte)
 *
 * ```ts import.meta.vitest
 * import { Samples } from "effect-comfy/testing"
 *
 * const ascii = (text: string) => new TextEncoder().encode(text)
 *
 * Samples.pngChunk("tEXt", ascii("a")) // => new Uint8Array([0, 0, 0, 1, ...ascii("tEXt"), ...ascii("a"), 0, 0, 0, 0])
 * ```
 *
 * @since 0.0.0
 * @category png files
 */
export const pngChunk = (type: string, data: Uint8Array): Uint8Array => {
  const bytes = new Uint8Array(12 + data.length)
  new DataView(bytes.buffer).setUint32(0, data.length)
  bytes.set(ascii(type), 4)
  bytes.set(data, 8)
  return bytes
}

/**
 * A `tEXt` chunk, as ComfyUI's SaveImage writes its `prompt` and `workflow`.
 *
 * **Example** (A keyword and its value, split by a NUL byte)
 *
 * ```ts import.meta.vitest
 * import { Samples } from "effect-comfy/testing"
 *
 * Samples.pngText("prompt", "{}") // => Samples.pngChunk("tEXt", new TextEncoder().encode("prompt\0{}"))
 * ```
 *
 * @since 0.0.0
 * @category png files
 */
export const pngText = (keyword: string, value: string): Uint8Array => pngChunk("tEXt", ascii(`${keyword}\0${value}`))

/**
 * A PNG file: the signature, the chunks given, and `IEND`.
 *
 * **Example** (A PNG of one text chunk)
 *
 * ```ts import.meta.vitest
 * import { Samples } from "effect-comfy/testing"
 *
 * const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
 * const text = Samples.pngText("prompt", "{}")
 * const end = Samples.pngChunk("IEND", new Uint8Array())
 *
 * Samples.png(text) // => new Uint8Array([...signature, ...text, ...end])
 * ```
 *
 * @since 0.0.0
 * @category png files
 */
export const png = (...chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ...chunks,
    pngChunk("IEND", ascii(""))
  ]
  const bytes = new Uint8Array(Array.reduce(parts, 0, (total, part) => total + part.length))
  Array.reduce(parts, 0, (offset, part) => {
    bytes.set(part, offset)
    return offset + part.length
  })
  return bytes
}
