/**
 * Pure workflow inspection helpers for routing:
 * - `extractNodeClasses`: unique sorted `class_type` names required by a workflow
 *   (for capability-aware routing across heterogeneous custom-node fleets).
 * - `extractWorkflowAffinity`: deterministic affinity key from the model files
 *   a workflow's loaders name, by `PoolAffinity`'s tiers (for VRAM-warm
 *   `HashRing` routing).
 * - `extractTemplateAffinity`: the same key for a template run with params,
 *   read from the template's description.
 */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import { ApiNode, type ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import type * as Template from "../../workflow/Template.ts"

const decodeApiNode = Schema.decodeUnknownOption(ApiNode)

/** The weight tiers, heaviest first; `PoolAffinity.Tier` is made of them. */
export const tierOrder = ["model", "encoder", "vae", "processor", "adapter"] as const

/** One of `tierOrder`. */
export type TierName = (typeof tierOrder)[number]

/** What `PoolAffinity.Config` holds, which the key is made by. */
export interface AffinityConfig {
  readonly loaders: Readonly<Record<string, Readonly<Record<string, TierName>>>>
  readonly tiers: ReadonlyArray<TierName>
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

// ComfyUI names a DynamicGroup's fields `<group>.<index>.<field>`, the index
// written without leading zeros.
const isRowIndex = (part: string): boolean => /^(?:0|[1-9]\d*)$/.test(part)

// `loras.0.lora_name` as the loader table names every row's field: `loras.*.lora_name`.
const rowPattern = (input: string): string =>
  Array.join(
    Array.map(String.split(input, "."), (part) => (isRowIndex(part) ? "*" : part)),
    "."
  )

// The tier of `input` of `classType`: by its own name, else as a DynamicGroup
// row's field.
const tierOf = (config: AffinityConfig, classType: string, input: string): Option.Option<TierName> =>
  Option.flatMap(Record.get(config.loaders, classType), (inputs) =>
    Option.orElse(Record.get(inputs, input), () => Record.get(inputs, rowPattern(input)))
  )

interface Part {
  readonly tier: TierName
  readonly file: string
}

// One loader input's value as a part of the key, or none for an input that
// names no model file or a value that is not a file name.
const loaderPart = (config: AffinityConfig, classType: string, input: string, value: unknown): Option.Option<Part> =>
  Predicate.isString(value) && !String.isEmpty(value)
    ? Option.map(tierOf(config, classType, input), (tier) => ({ tier, file: value }))
    : Option.none()

// The parts of the tiers `config` keys on, else those of the heaviest tier
// present, written `<tier>:<file>`, sorted and joined: the same models give
// the same key whatever loads them and in whatever order.
const keyOf = (config: AffinityConfig, parts: ReadonlyArray<Part>): Option.Option<string> => {
  const chosen = Array.filter(parts, (part) => Array.contains(config.tiers, part.tier))
  const used = Array.isReadonlyArrayNonEmpty(chosen)
    ? chosen
    : Option.match(
        Array.findFirst(tierOrder, (tier) => Array.some(parts, (part) => part.tier === tier)),
        {
          onNone: () => [],
          onSome: (heaviest) => Array.filter(parts, (part) => part.tier === heaviest)
        }
      )
  const unique = Array.sort(Array.dedupe(Array.map(used, (part) => `${part.tier}:${part.file}`)), String.Order)
  return Array.isReadonlyArrayNonEmpty(unique) ? Option.some(Array.join(unique, "|")) : Option.none()
}

/**
 * The affinity key of `workflow`
 * (`encoder:t5xxl_fp16.safetensors|model:flux1-dev.safetensors`), from the
 * files its loaders name, or none when no loader `config` knows names a file.
 * Node ids play no part.
 */
export const extractWorkflowAffinity = (config: AffinityConfig, workflow: ApiWorkflow): Option.Option<string> =>
  keyOf(
    config,
    Array.flatMap(Record.values(workflow), (raw) =>
      Option.match(decodeApiNode(raw), {
        onNone: () => [],
        onSome: (node) =>
          Array.getSomes(
            Array.map(Record.toEntries(node.inputs), ([input, value]) =>
              loaderPart(config, node.class_type, input, value)
            )
          )
      })
    )
  )

/**
 * The key `extractWorkflowAffinity` gives the workflow a template runs with
 * `params`, from the template's description: each loader input takes the
 * value `params` gives one of its names (its address, or a name from its
 * title or settings), else the template's own value.
 */
export const extractTemplateAffinity = (
  config: AffinityConfig,
  description: Template.Description,
  params: Readonly<Record<string, unknown>>
): Option.Option<string> =>
  keyOf(
    config,
    Array.getSomes(
      Array.map(description.parameters, (parameter) => {
        const given = Array.findFirst([parameter.address, ...parameter.names], (name) => Record.get(params, name))
        return loaderPart(
          config,
          parameter.classType,
          parameter.input,
          Option.getOrElse(given, () => parameter.value)
        )
      })
    )
  )
