import { Graph } from "../../../../src/graph/index.ts"
import * as Nodes from "./nodes.ts"

/**
 * Written by `comfy to-ts` from a ComfyUI workflow. `workflow` is the workflow
 * this builds, in ComfyUI's API format, and `outputs` its output nodes, whose
 * ids `Graph.nodeId` gives.
 */
export const { workflow, result: outputs } = Graph.buildWith((graph) => {
  const checkpointLoaderSimple = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "model.safetensors" })
  graph.add(Nodes.LoraStack, {
    model: checkpointLoaderSimple.MODEL,
    loras: [
      { lora_name: "detail.safetensors", strength: 0.8 },
      { lora_name: "style.safetensors", strength: 0.4 }
    ]
  })
  const cat = graph.add(Nodes.LoadImage, { image: "cat.png" }, { title: "Cat" })
  const dog = graph.add(Nodes.LoadImage, { image: "dog.png" }, { title: "Dog" })
  const batchImages = graph.add(Nodes.BatchImages, { images: [cat.IMAGE, undefined, dog.IMAGE] })
  const blend = graph.add(Nodes.Blend, { image: batchImages, weights: { highlights: 0.5 } })
  const curves = graph.add(Nodes.Curves, { image: blend, preset: "contrast", strength: 1.5 })
  const savePNG = graph.add(
    Nodes.SaveImageAdvanced,
    { images: curves, filename_prefix: "curves", format: { png: { bit_depth: "16-bit" } } },
    { title: "Save PNG" }
  )
  const saveWebP = graph.add(
    Nodes.SaveImageAdvanced,
    { images: curves, filename_prefix: "curves", format: "webp" },
    { title: "Save WebP" }
  )
  // Not checked: "Upscale (Custom)" is not in the node list.
  const upscaleCustom = graph.node("Upscale (Custom)", {
    image: curves,
    sizes: [
      [512, 512],
      [1024, 1024]
    ],
    note: 'A "sharper" look, with a\u200Bhidden break'
  })
  return { savePNG, saveWebP, upscaleCustom }
})
