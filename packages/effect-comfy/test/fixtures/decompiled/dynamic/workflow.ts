import { Graph } from "../../../../src/graph/index.ts"
import * as Nodes from "./nodes.ts"

const [model] = Nodes.CheckpointLoaderSimple({ ckpt_name: "model.safetensors" })
const loraStack = Nodes.LoraStack({
  model,
  loras: [
    { lora_name: "detail.safetensors", strength: 0.8 },
    { lora_name: "style.safetensors", strength: 0.4 }
  ]
})
const [cat] = Nodes.LoadImage({ image: "cat.png" }, "Cat")
const [dog] = Nodes.LoadImage({ image: "dog.png" }, "Dog")
const batchImages = Nodes.BatchImages({ images: [cat, undefined, dog] })
const blend = Nodes.Blend({ image: batchImages, weights: { highlights: 0.5 } })
const curves = Nodes.Curves({ image: blend, preset: "contrast", strength: 1.5 })
const savePNG = Nodes.SaveImageAdvanced(
  { images: curves, filename_prefix: "curves", format: { png: { bit_depth: "16-bit" } } },
  "Save PNG"
)
const saveWebP = Nodes.SaveImageAdvanced({ images: curves, filename_prefix: "curves", format: "webp" }, "Save WebP")
// Not checked: "Upscale (Custom)" is not in the node list.
const upscaleCustom = Graph.unchecked("Upscale (Custom)", {
  image: curves,
  sizes: [
    [512, 512],
    [1024, 1024]
  ],
  note: 'A "sharper" look, with a\u200Bhidden break'
})

/**
 * Written by `comfy to-ts` from a ComfyUI workflow. `workflow` is the workflow
 * these nodes make, in ComfyUI's API format, and `ids` the ids that the nodes
 * given have there, to find their results in a run's outputs.
 */
export const { workflow, ids } = Graph.compile({ loraStack, savePNG, saveWebP, upscaleCustom })
