import * as Nodes from "./nodes.ts"
// ---cut---
const [model, clip, vae] = Nodes.CheckpointLoaderSimple({
  ckpt_name: "sd_xl_base_1.0.safetensors"
})
const prompt = Nodes.CLIPTextEncode({
  text: "a lighthouse in a storm",
  clip: vae
})
// ---cut-after---

export { clip, model, prompt }
