/** Notes as ComfyUI's add-on takes them, for the tests of what reads them. */
import { Array } from "effect"
import type { RunInside, RunProfile, RunRecord } from "../../src/records/index.ts"
import { begun, idAt } from "./runs.ts"

/** The prompts of this run, and of the one before it. */
export const ownPrompt = "363b6a69-59c2-4d20-ab59-ec7e646868b3"
export const otherPrompt = "0b6c1c1e-8b0f-4a53-9a53-0f7a3c6b8f10"

export const gigabyte = 1_000_000_000

/** A checkpoint with a LoRA on it, sampled in twenty steps. */
export const workflow = {
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "drawings/ink.safetensors" } },
  "5": { class_type: "LoraLoaderModelOnly", inputs: { model: ["4", 0], lora_name: "gold.safetensors" } },
  "6": { class_type: "CLIPTextEncode", inputs: { text: "~3f2a9c01b2c3", clip: ["4", 1] } },
  "3": { class_type: "KSampler", inputs: { steps: 20, model: ["5", 0], positive: ["6", 0] } },
  "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } }
}

/** When each of `count` steps was done, the first at `from`, and `each` apart. */
export const steps = (count: number, from: number, each: number): ReadonlyArray<readonly [number, number]> =>
  Array.makeBy(count, (index) => [index + 1, from + index * each] as const)

/** These notes, and nothing else. */
export const notes = (some: Partial<RunInside.Inside>): RunInside.Inside => ({
  addOn: "0.3.0",
  ms: 0,
  nodes: {},
  loads: [],
  out: [],
  spans: [],
  off: [],
  ...some
})

/** A record with these notes. */
export const noted = (
  inside: Partial<RunInside.Inside>,
  more: Partial<RunRecord.RunRecord> = {}
): RunRecord.RunRecord => begun(idAt(26, "5f0c1a"), { workflow, promptId: ownPrompt, ...more, inside: notes(inside) })

const load = (more: Pick<RunInside.Load, "node" | "kind" | "model" | "at" | "ms" | "size">): RunInside.Load => ({
  ...more,
  device: "cuda:0",
  was: 0,
  held: more.size
})

/** 51 seconds, 38 of which went on loading a model that ComfyUI had until the run of another workflow. */
export const loadedAgain = noted({
  ms: 51_000,
  nodes: {
    "4": {
      at: 5,
      ms: 33_000,
      had: { why: "room", ago: 60_000, by: otherPrompt },
      spent: { reads: 32_500 },
      read: 9.75 * gigabyte,
      reading: 30_000
    },
    "5": { at: 33_005, ms: 0 },
    "6": { at: 33_005, ms: 2_000, spent: { moves: 1_500 } },
    "3": { at: 35_005, ms: 14_500, spent: { moves: 4_000 }, steps: steps(20, 39_600, 500) },
    "8": { at: 49_505, ms: 1_400, spent: { moves: 300 } }
  },
  loads: [
    load({ node: "6", kind: "clip", model: "SDXLClipModel", size: 1.6 * gigabyte, at: 33_100, ms: 1_500 }),
    load({ node: "3", kind: "model", model: "SDXL", size: 5.1 * gigabyte, at: 35_100, ms: 4_000 }),
    load({ node: "8", kind: "vae", model: "AutoencoderKL", size: 0.2 * gigabyte, at: 49_600, ms: 300 })
  ],
  spans: [
    { node: "4", what: "reads", at: 5, ms: 32_500 },
    { node: "6", what: "moves", at: 33_100, ms: 1_500 },
    { node: "3", what: "moves", at: 35_100, ms: 4_000 },
    { node: "8", what: "moves", at: 49_600, ms: 300 }
  ],
  out: [{ node: "3", kind: "clip", model: "SDXLClipModel", at: 35_100, freed: 1.6 * gigabyte }]
})

/** A close look at two steps of 400 ms, of which the first three operations are kept one by one. */
export const looked: RunProfile.Looked = {
  node: "3",
  steps: 2,
  at: 40_100,
  ms: 800,
  computes: 680,
  moves: 80,
  waits: 40,
  arrives: 300,
  stalls: 80,
  ops: [
    ["aten::mm", 420, 500],
    ["copy to the GPU", 200, 360],
    ["aten::mul", 800, 160],
    ["aten::addmm", 8, 20]
  ],
  names: ["aten::mm", "copy to the GPU", "aten::mul"],
  each: [
    [0, 0, 1_200],
    [1, 1_000, 900],
    [2, 1_250, 300]
  ],
  more: 1_425
}

/** The same run while the models were still there: 12 seconds. */
export const stillLoaded = noted(
  {
    ms: 12_100,
    nodes: {
      "3": { at: 0, ms: 10_600, steps: steps(20, 530, 530) },
      "8": { at: 10_600, ms: 1_400 }
    }
  },
  { id: idAt(40, "77aa01") }
)
