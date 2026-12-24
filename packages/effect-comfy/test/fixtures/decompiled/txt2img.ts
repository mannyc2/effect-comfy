import { Graph } from "../../../src/graph/index.ts"
import * as Nodes from "../nodes.ts"

const [model, clip, vae] = Nodes.CheckpointLoaderSimple({ ckpt_name: "v1-5-pruned-emaonly.safetensors" })
const emptyLatentImage = Nodes.EmptyLatentImage()
const positive = Nodes.CLIPTextEncode({ text: "a cat in a hat", clip }, "Positive")
const negative = Nodes.CLIPTextEncode({ text: "blurry", clip }, "Negative")
const kSampler = Nodes.KSampler({ model, seed: 156680208700286, positive, negative, latent_image: emptyLatentImage })
const vaeDecode = Nodes.VAEDecode({ samples: kSampler, vae })
const saveImage = Nodes.SaveImage({ images: vaeDecode })

/**
 * Written by `comfy to-ts` from a ComfyUI workflow. `workflow` is the workflow
 * these nodes make, in ComfyUI's API format, and `ids` the ids that the nodes
 * given have there, to find their results in a run's outputs.
 */
export const { workflow, ids } = Graph.compile({ saveImage })
