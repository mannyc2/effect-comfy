/**
 * Workflows in ComfyUI's editor format, using the classes in `objectInfo.ts`.
 *
 * Written by hand from what ComfyUI's editor saves, not exported from a real
 * ComfyUI, and trimmed to the keys the conversion reads plus a few it keeps
 * (`pos`, `size`). Each converts to the API workflow named beside it.
 */
import type { ComfySchema } from "../../src/index.ts"

/**
 * The default text-to-image workflow as File > Save writes it (version 0.4,
 * links as tuples). Converts to `txt2img` in `workflows.ts`.
 */
export const txt2imgEditor: ComfySchema.Workflow = {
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
 */
export const subgraphEditor: ComfySchema.Workflow = {
  version: 0.4,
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
            id: 1,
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
          { id: 1, origin_id: -10, origin_slot: 0, target_id: 1, target_slot: 0, type: "IMAGE" },
          { id: 2, origin_id: -10, origin_slot: 1, target_id: 1, target_slot: 1, type: "FLOAT" },
          { id: 3, origin_id: 1, origin_slot: 0, target_id: -20, target_slot: 0, type: "IMAGE" }
        ]
      }
    ]
  }
}

/** What `subgraphEditor` converts to: the inner node's id is `2:1`. */
export const subgraphApi = {
  "1": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Photo" } },
  "2:1": {
    class_type: "ImageScaleBy",
    inputs: { image: ["1", 0], upscale_method: "area", scale_by: 3, sharpen: false },
    _meta: { title: "Upscale Image By" }
  },
  "3": {
    class_type: "SaveImage",
    inputs: { images: ["2:1", 0], filename_prefix: "big" },
    _meta: { title: "Save Image" }
  }
}

/**
 * A subgraph inside a subgraph: the root's node 5 holds node 7, which
 * holds the scaling node 2. Converts to `nestedApi`.
 */
export const nestedEditor: ComfySchema.Workflow = {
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

/** What `nestedEditor` converts to. */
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
