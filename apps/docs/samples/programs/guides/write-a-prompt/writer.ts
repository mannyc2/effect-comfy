import { Layer } from "effect"
import { ComfyLanguageModel } from "effect-comfy"
import { Comfy } from "./comfy.ts"

/** A language model in ComfyUI, and ComfyUI itself. */
export const Writer = ComfyLanguageModel.layer(
  "qwen3vl_4b_int8_convrot.safetensors",
  { type: "krea2" }
).pipe(Layer.provideMerge(Comfy))
