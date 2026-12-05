/**
 * Pure workflow inspection helpers for Phase 4 routing:
 * - `extractNodeClasses`: unique sorted `class_type` names required by a workflow
 *   (for capability-aware routing across heterogeneous custom-node fleets).
 * - `extractWorkflowAffinity`: deterministic model/checkpoint affinity key from
 *   standard ComfyUI model-loader nodes (for VRAM-warm `HashRing` routing).
 */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import { ApiNode, type ApiWorkflow } from "../../workflow/ApiWorkflow.ts"

const decodeApiNode = Schema.decodeUnknownOption(ApiNode)

const MODEL_LOADER_KEYS: Readonly<Record<string, ReadonlyArray<string>>> = {
  CheckpointLoaderSimple: ["ckpt_name"],
  CheckpointLoader: ["ckpt_name", "config_name"],
  UNETLoader: ["unet_name"],
  DiffusionModelLoader: ["unet_name", "model_name"],
  DualCLIPLoader: ["clip_name1", "clip_name2"],
  CLIPLoader: ["clip_name"],
  VAELoader: ["vae_name"],
  LoraLoader: ["lora_name"],
  LoraLoaderModelOnly: ["lora_name"],
  ControlNetLoader: ["control_net_name"],
  UpscaleModelLoader: ["model_name"]
}

/** Unique, sorted ComfyUI `class_type` names referenced by `workflow`. */
export const extractNodeClasses = (workflow: ApiWorkflow): ReadonlyArray<string> => {
  const classes: Array<string> = []
  for (const raw of Record.values(workflow)) {
    const node = decodeApiNode(raw)
    if (Option.isSome(node) && !String.isEmpty(node.value.class_type)) {
      classes.push(node.value.class_type)
    }
  }
  return Array.sort(Array.dedupe(classes), String.Order)
}

/**
 * Extracts a deterministic, node-ID-independent affinity key from model loader
 * inputs in `workflow` (e.g. `CheckpointLoaderSimple:ckpt_name=sd_xl_base_1.0.safetensors`),
 * or `Option.none()` when no known model loader has a literal string input.
 */
export const extractWorkflowAffinity = (workflow: ApiWorkflow): Option.Option<string> => {
  const parts: Array<string> = []
  for (const raw of Record.values(workflow)) {
    const node = decodeApiNode(raw)
    if (Option.isNone(node)) {
      continue
    }
    const keys = Record.get(MODEL_LOADER_KEYS, node.value.class_type)
    if (Option.isNone(keys)) {
      continue
    }
    for (const key of keys.value) {
      const value = Record.get(node.value.inputs, key)
      if (Option.isSome(value) && Predicate.isString(value.value) && !String.isEmpty(value.value)) {
        parts.push(`${node.value.class_type}:${key}=${value.value}`)
      }
    }
  }
  const unique = Array.sort(Array.dedupe(parts), String.Order)
  return Array.isReadonlyArrayNonEmpty(unique) ? Option.some(Array.join(unique, "|")) : Option.none()
}
