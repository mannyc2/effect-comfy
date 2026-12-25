/** Two small workflows that make a picture, the second in fewer steps. */
import type { ApiWorkflow } from "effect-comfy/workflow"

export const slow: ApiWorkflow.Nodes = {
  "1": { class_type: "UNETLoader", inputs: { unet_name: "big.safetensors" } },
  "2": { class_type: "CLIPLoader", inputs: { clip_name: "words.safetensors" } },
  "3": { class_type: "CLIPTextEncode", inputs: { text: "a red fox", clip: ["2", 0] }, _meta: { title: "Positive" } },
  "4": { class_type: "CLIPTextEncode", inputs: { text: "blurry", clip: ["2", 0] }, _meta: { title: "Negative" } },
  "5": { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024 } },
  "6": { class_type: "PrimitiveInt", inputs: { value: 50 } },
  "7": { class_type: "PrimitiveInt", inputs: { value: 4 } },
  "8": { class_type: "PrimitiveBoolean", inputs: { value: false } },
  "9": { class_type: "ComfySwitchNode", inputs: { on_false: ["6", 0], on_true: ["7", 0], switch: ["8", 0] } },
  "10": { class_type: "LoraLoaderModelOnly", inputs: { model: ["1", 0], lora_name: "quick.safetensors" } },
  "11": { class_type: "ComfySwitchNode", inputs: { on_false: ["1", 0], on_true: ["10", 0], switch: ["8", 0] } },
  "12": {
    class_type: "KSampler",
    inputs: {
      model: ["11", 0],
      positive: ["3", 0],
      negative: ["4", 0],
      latent_image: ["5", 0],
      steps: ["9", 0],
      cfg: 4.000000000000001,
      seed: 1
    }
  },
  "13": { class_type: "VAELoader", inputs: { vae_name: "vae.safetensors" } },
  "14": { class_type: "VAEDecode", inputs: { samples: ["12", 0], vae: ["13", 0] } },
  "15": { class_type: "SaveImage", inputs: { images: ["14", 0], filename_prefix: "slow" } }
}

export const quick: ApiWorkflow.Nodes = {
  "20": { class_type: "UNETLoader", inputs: { unet_name: "big.safetensors" } },
  "21": { class_type: "CLIPLoader", inputs: { clip_name: "words.safetensors" } },
  "22": { class_type: "CLIPTextEncode", inputs: { text: "a red fox", clip: ["21", 0] }, _meta: { title: "Prompt" } },
  "23": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["22", 0] } },
  "24": { class_type: "EmptyLatentImage", inputs: { width: 1024, height: 1024 } },
  "25": { class_type: "LoraLoaderModelOnly", inputs: { model: ["20", 0], lora_name: "two-steps.safetensors" } },
  "26": {
    class_type: "KSampler",
    inputs: {
      model: ["25", 0],
      positive: ["22", 0],
      negative: ["23", 0],
      latent_image: ["24", 0],
      steps: 2,
      cfg: 4,
      seed: 2
    }
  },
  "27": { class_type: "VAELoader", inputs: { vae_name: "vae.safetensors" } },
  "28": { class_type: "VAEDecode", inputs: { samples: ["26", 0], vae: ["27", 0] } },
  "29": { class_type: "SaveImage", inputs: { images: ["28", 0], filename_prefix: "slow" } }
}
