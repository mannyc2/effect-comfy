import { assert, it } from "@effect/vitest"
import { Array, Effect, Option, Record } from "effect"
import { gistOf } from "../../../src/draw/internal/gist.ts"
import { nodeOf, specsOf, viewOf } from "../samples.ts"

const number = ["INT", { default: 1 }]
const switched = ["COMBO", { options: ["enable", "disable"] }]

const inputs: Readonly<Record<string, object>> = {
  CheckpointLoaderSimple: { ckpt_name: ["COMBO", { options: [] }] },
  DualCLIPLoader: {
    clip_name1: ["COMBO", { options: [] }],
    clip_name2: ["COMBO", { options: [] }],
    type: ["COMBO", { options: ["flux"] }]
  },
  LoraLoader: { lora_name: ["COMBO", { options: [] }], strength_model: ["FLOAT", { step: 0.01 }] },
  CLIPTextEncode: { text: ["STRING", { multiline: true }] },
  KSamplerAdvanced: { add_noise: switched, noise_seed: number, steps: number, cfg: ["FLOAT", { step: 0.1 }] },
  EmptyLatentImage: { width: number, height: number, batch_size: number },
  Scale: { upscale_method: ["COMBO", { options: ["area"] }], megapixels: ["FLOAT", { step: 0.01 }] },
  SaveImage: { filename_prefix: ["STRING", {}] },
  SamplerSelect: { sampler_name: ["COMBO", { options: ["euler"] }] },
  PrimitiveInt: { value: number },
  Switch: { switch: ["BOOLEAN", {}] },
  Free: { note: ["STRING", {}], mode: ["COMBO", { options: ["auto"] }], times: number }
}

const classes = specsOf(Record.map(inputs, (required, name) => ({ name, input: { required }, output: ["MODEL"] })))

// What is told of a node with these values. A link feeds the widgets that are named.
const told = Effect.fnUntraced(function* (
  type: string,
  values: ReadonlyArray<unknown>,
  fed: ReadonlyArray<string> = []
) {
  const view = yield* viewOf(
    {
      nodes: [
        {
          id: 1,
          type,
          inputs: Array.map(fed, (name, link) => ({ name, type: "INT", widget: { name }, link })),
          widgets_values: values
        },
        {
          id: 2,
          type: "PrimitiveInt",
          outputs: [{ name: "INT", type: "INT", links: Array.map(fed, (_, link) => link) }]
        }
      ],
      links: Array.map(fed, (_, link) => [link, 2, 0, 1, link, "INT"])
    },
    classes
  )
  return Option.getOrNull(gistOf(yield* nodeOf(view, "1")))
})

it.effect.each([
  ["the file of a model, without its folder and ending", "CheckpointLoaderSimple", ["sd/ink.v2.safetensors"], "ink.v2"],
  ["how many more models there are", "DualCLIPLoader", ["flux\\t5.gguf", "clip_l.safetensors", "flux"], "t5 +1"],
  ["what else a loader has, without a file", "LoraLoader", [null, 0.8], "strength_model 0.8"],
  ["the first model there is", "DualCLIPLoader", ["", "clip_l.safetensors", "flux"], "clip_l"],
  ["nothing of numbers that are not there", "EmptyLatentImage", ["", "", 1], null],
  ["a prompt, on one line", "CLIPTextEncode", ["  a fox\n\nin the snow "], "a fox in the snow"],
  ["nothing of an empty prompt", "CLIPTextEncode", [" "], null],
  [
    "the steps and the CFG of a sampler",
    "KSamplerAdvanced",
    ["enable", 7, "fixed", 20, 6.5],
    "20 steps \u{b7} cfg 6.5"
  ],
  ["the size of an image", "EmptyLatentImage", [1024, 768, 4], "1024 \u{d7} 768"],
  ["a number with its name, before the way to scale", "Scale", ["area", 1.5], "megapixels 1.5"],
  ["nothing of where a file goes", "SaveImage", ["fox"], null],
  ["a choice as it is", "SamplerSelect", ["euler"], "euler"],
  ["a value without the name that says no more", "PrimitiveInt", [12, "fixed"], "12"],
  ["what a switch is for", "Switch", [true], "switch on"],
  ["the first that says something", "Free", ["", "auto", 3], "times 3"]
] as const)("tells %s", ([, type, values, expected]) =>
  Effect.gen(function* () {
    assert.strictEqual(yield* told(type, values), expected)
  })
)

it.effect("tells only what the node itself says, and not what a link feeds", () =>
  Effect.gen(function* () {
    const sampler = ["enable", 7, "fixed", 20, 6.5]
    assert.strictEqual(yield* told("KSamplerAdvanced", sampler, ["steps"]), "cfg 6.5")
    assert.strictEqual(yield* told("KSamplerAdvanced", sampler, ["steps", "cfg"]), "add_noise enable")
    assert.isNull(yield* told("EmptyLatentImage", [1024, 768, 4], ["width", "height"]))
    assert.isNull(yield* told("CLIPTextEncode", ["a fox"], ["text"]))
  })
)
