/** What the fake ComfyUI has and says of itself, unless a test gives it something else. */
import { type Record, Redacted } from "effect"
import type * as ComfySchema from "../../ComfySchema.ts"
import { subgraphEditor, txt2imgEditor, upscale } from "../Samples.ts"

/**
 * The host's bearer token.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const token = Redacted.make("s3cret")

/**
 * One preview image, as ComfyUI would send it.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const previewBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

/**
 * The bytes `GET /view` serves for `ComfyUI_00001_.png`: a 2 by 2 RGBA PNG
 * (red, half-transparent green, transparent blue, white), so that
 * `/view?channel=` and `/upload/mask` have an image to work on.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const imageBytes = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x06, 0x00, 0x00, 0x00, 0x72, 0xb6, 0x0d, 0x24, 0x00, 0x00, 0x00, 0x14, 0x49,
  0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0x08, 0x1b, 0x18, 0xc0, 0x34, 0x10, 0x00, 0x00,
  0x3f, 0xd7, 0x08, 0x79, 0x5f, 0xc7, 0x6d, 0xb1, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
])

/**
 * The image that a prompt left to the fake gives at each output node that
 * takes one, and which the output folder holds from the start.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const outputImage: ComfySchema.ImageRef = { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }

/**
 * What `GET /system_stats` sends.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const systemStats = {
  system: {
    os: "posix",
    python_version: "3.12.9",
    embedded_python: false,
    comfyui_version: "0.3.40",
    pytorch_version: "2.7.0+cu128",
    argv: ["main.py"],
    ram_total: 67_000_000_000,
    ram_free: 50_000_000_000
  },
  devices: [
    {
      name: "cuda:0 NVIDIA GeForce RTX 4090 : cudaMallocAsync",
      type: "cuda",
      index: 0,
      vram_total: 25_000_000_000,
      vram_free: 20_000_000_000,
      torch_vram_total: 0,
      torch_vram_free: 0
    }
  ]
}

/**
 * What `GET /features` sends, and the `feature_flags` message a client gets
 * when it sends its own: ComfyUI 0.46.0's.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const serverFeatures = {
  show_signin_button: false,
  enable_telemetry: false,
  partner_run_gate_enabled: true,
  partner_node_token: true,
  local_web_sso: true,
  supports_preview_metadata: true,
  supports_model_type_tags: true,
  max_upload_size: 104_857_600,
  extension: { manager: { supports_v4: true } },
  node_replacements: true,
  assets: false,
  deploy_to_cloud: false
}

/**
 * What `GET /node_replacements` sends: four of the replacements ComfyUI
 * 0.46.4 registers for its own nodes (`comfy_extras/nodes_replacements.py`),
 * as its `NodeReplace.as_dict` writes them.
 *
 * @since 0.0.4
 * @category fixtures
 */
export const nodeReplacements = {
  ResizeImagesByLongerEdge: [
    {
      new_node_id: "ImageScaleToMaxDimension",
      old_node_id: "ResizeImagesByLongerEdge",
      old_widget_ids: ["longer_edge"],
      input_mapping: [
        { new_id: "image", old_id: "images" },
        { new_id: "largest_size", old_id: "longer_edge" },
        { new_id: "upscale_method", set_value: "lanczos" }
      ],
      output_mapping: [{ new_idx: 0, old_idx: 0 }]
    }
  ],
  ImageBatch: [
    {
      new_node_id: "BatchImagesNode",
      old_node_id: "ImageBatch",
      old_widget_ids: null,
      input_mapping: [
        { new_id: "images.image0", old_id: "image1" },
        { new_id: "images.image1", old_id: "image2" }
      ],
      output_mapping: null
    }
  ],
  T2IAdapterLoader: [
    {
      new_node_id: "ControlNetLoader",
      old_node_id: "T2IAdapterLoader",
      old_widget_ids: null,
      input_mapping: [{ new_id: "control_net_name", old_id: "t2i_adapter_name" }],
      output_mapping: null
    }
  ],
  Load3DAnimation: [
    {
      new_node_id: "Load3D",
      old_node_id: "Load3DAnimation",
      old_widget_ids: null,
      input_mapping: null,
      output_mapping: null
    }
  ]
}

/**
 * The metadata `GET /view_metadata/{folder}` sends for the fake's own model
 * files, by folder and file: sample `modelspec.*` keys for the checkpoint
 * `sd_xl_base_1.0.safetensors`. The other checkpoint,
 * `v1-5-pruned-emaonly.safetensors`, has none, as a file whose header holds
 * no `__metadata__`.
 *
 * @since 0.0.4
 * @category fixtures
 */
export const modelMetadata: Readonly<Record<string, Readonly<Record<string, ComfySchema.ModelMetadata>>>> = {
  checkpoints: {
    "sd_xl_base_1.0.safetensors": {
      "modelspec.sai_model_spec": "1.0.0",
      "modelspec.architecture": "stable-diffusion-xl-v1-base",
      "modelspec.title": "SDXL 1.0 Base",
      "modelspec.resolution": "1024x1024"
    }
  }
}

/**
 * The settings `txt2img.json` carries under `extra`.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const savedSettings = { description: "A picture from a prompt", params: { prompt: { input: "Positive.text" } } }

/**
 * The files in the user's `workflows` folder, by path: one in the editor
 * format with template settings, one in the API format in a subfolder, the
 * editor's bookmarks, and a file that is not a workflow.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const savedWorkflows: Readonly<Record<string, unknown>> = {
  "txt2img.json": { ...txt2imgEditor, extra: { "effect-comfy": savedSettings } },
  "api/upscale.json": upscale,
  ".index.json": { favorites: [] },
  "notes.txt": "not a workflow"
}

/**
 * When every saved workflow last changed, in seconds, as ComfyUI sends it: a
 * file's time is finer than a millisecond.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const savedAt = 1_764_000_000.250_123

/**
 * ComfyUI's template gallery, and one custom node's templates.
 *
 * @since 0.0.0
 * @category fixtures
 */
export const gallery: {
  readonly index: ReadonlyArray<unknown>
  readonly custom: Readonly<Record<string, ReadonlyArray<string>>>
  /** Each workflow, by its path under `/templates` or `/api/workflow_templates`. */
  readonly workflows: Readonly<Record<string, unknown>>
} = {
  index: [
    {
      title: "Basics",
      templates: [
        {
          name: "default",
          title: "Image Generation",
          description: "Make a picture",
          mediaType: "image",
          tags: ["Text to Image", "Image"],
          models: ["SD1.5"],
          size: 4_265_146_304,
          usage: 120,
          openSource: true
        }
      ]
    }
  ],
  custom: { "comfyui-scaler": ["scale-photo"] },
  workflows: { "default.json": txt2imgEditor, "comfyui-scaler/scale-photo.json": subgraphEditor }
}

/**
 * The model folders ComfyUI knows, with the files in each, which
 * `GET /models/{folder}` lists, unless the options give others. The
 * checkpoints are those the samples' `CheckpointLoaderSimple` offers, as
 * ComfyUI lists the same folder for both.
 */
export const modelFolders: Readonly<Record<string, ReadonlyArray<string>>> = {
  checkpoints: ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"],
  embeddings: ["easynegative.safetensors"],
  loras: [],
  vae: []
}
