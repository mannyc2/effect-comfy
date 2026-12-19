/**
 * Pure workflow inspection helpers for Phase 4 routing:
 * - `extractNodeClasses`: unique sorted `class_type` names required by a workflow
 *   (for capability-aware routing across heterogeneous custom-node fleets).
 * - `extractWorkflowAffinity`: deterministic model/checkpoint affinity key from
 *   standard ComfyUI model-loader nodes (for VRAM-warm `HashRing` routing).
 * - `extractTemplateAffinity`: the same key for a template run with params,
 *   read from the template's description.
 */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import { ApiNode, type ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import type * as Template from "../../workflow/Template.ts"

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

// One model loader input's literal value as a part of an affinity key, or none
// for any other input or a value that is not a file name.
const loaderPart = (classType: string, input: string, value: unknown): Option.Option<string> =>
  Option.flatMap(Record.get(MODEL_LOADER_KEYS, classType), (keys) =>
    Array.contains(keys, input) && Predicate.isString(value) && !String.isEmpty(value)
      ? Option.some(`${classType}:${input}=${value}`)
      : Option.none()
  )

const affinityOf = (parts: ReadonlyArray<string>): Option.Option<string> => {
  const unique = Array.sort(Array.dedupe(parts), String.Order)
  return Array.isReadonlyArrayNonEmpty(unique) ? Option.some(Array.join(unique, "|")) : Option.none()
}

/**
 * Extracts a deterministic, node-ID-independent affinity key from model loader
 * inputs in `workflow` (e.g. `CheckpointLoaderSimple:ckpt_name=sd_xl_base_1.0.safetensors`),
 * or `Option.none()` when no known model loader has a literal string input.
 */
export const extractWorkflowAffinity = (workflow: ApiWorkflow): Option.Option<string> =>
  affinityOf(
    Array.flatMap(Record.values(workflow), (raw) =>
      Option.match(decodeApiNode(raw), {
        onNone: () => [],
        onSome: (node) =>
          Array.getSomes(
            Array.map(Record.toEntries(node.inputs), ([input, value]) => loaderPart(node.class_type, input, value))
          )
      })
    )
  )

/**
 * The key `extractWorkflowAffinity` gives the workflow a template runs with
 * `params`, from the template's description: each model loader input takes
 * the value `params` gives one of its names (its address, or a name from its
 * title or settings), else the template's own value.
 */
export const extractTemplateAffinity = (
  description: Template.Description,
  params: Readonly<Record<string, unknown>>
): Option.Option<string> =>
  affinityOf(
    Array.getSomes(
      Array.map(description.parameters, (parameter) => {
        const given = Array.findFirst([parameter.address, ...parameter.names], (name) => Record.get(params, name))
        return loaderPart(
          parameter.classType,
          parameter.input,
          Option.getOrElse(given, () => parameter.value)
        )
      })
    )
  )
