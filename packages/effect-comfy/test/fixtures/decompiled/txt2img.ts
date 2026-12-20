import { Graph } from "../../../src/graph/index.ts"
import * as Nodes from "../nodes.ts"

/**
 * Written by `comfy to-ts` from a ComfyUI workflow. `workflow` is the workflow
 * this builds, in ComfyUI's API format, and `outputs` its output nodes, whose
 * ids `Graph.nodeId` gives.
 */
export const { workflow, result: outputs } = Graph.buildWith((graph) => {
  const checkpointLoaderSimple = graph.add(Nodes.CheckpointLoaderSimple, {
    ckpt_name: "v1-5-pruned-emaonly.safetensors"
  })
  const emptyLatentImage = graph.add(Nodes.EmptyLatentImage, { width: 512, height: 512, batch_size: 1 })
  const positive = graph.add(
    Nodes.CLIPTextEncode,
    { text: "a cat in a hat", clip: checkpointLoaderSimple.CLIP },
    { title: "Positive" }
  )
  const negative = graph.add(
    Nodes.CLIPTextEncode,
    { text: "blurry", clip: checkpointLoaderSimple.CLIP },
    { title: "Negative" }
  )
  const kSampler = graph.add(Nodes.KSampler, {
    model: checkpointLoaderSimple.MODEL,
    seed: 156680208700286,
    steps: 20,
    cfg: 8,
    sampler_name: "euler",
    scheduler: "normal",
    positive,
    negative,
    latent_image: emptyLatentImage,
    denoise: 1
  })
  const vaeDecode = graph.add(Nodes.VAEDecode, { samples: kSampler, vae: checkpointLoaderSimple.VAE })
  const saveImage = graph.add(Nodes.SaveImage, { images: vaeDecode, filename_prefix: "ComfyUI" })
  return { saveImage }
})
