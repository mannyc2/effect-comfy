/**
 * What made a picture, read from the workflow that ran: which of its many
 * texts, models and numbers it was, and nothing where that is not certain.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, Schema } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { type ApiWorkflow, NodeSpec, Recipe } from "../../src/workflow/index.ts"

type Inputs = Readonly<Record<string, unknown>>

const nodes = (all: Readonly<Record<string, readonly [classType: string, inputs: Inputs]>>): ApiWorkflow.ApiWorkflow =>
  Record.map(all, ([classType, inputs]) => ({ class_type: classType, inputs }))

const specsOf = (info: unknown) =>
  Effect.map(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(info), (decoded) => NodeSpec.fromObjectInfo(decoded))

const sampler = {
  seed: 7,
  steps: 20,
  cfg: 8,
  sampler_name: "euler",
  scheduler: "normal",
  denoise: 1,
  model: ["4", 0],
  positive: ["6", 0],
  negative: ["7", 0],
  latent_image: ["5", 0]
}

/** A picture made from a text, with other nodes or other inputs than the usual. */
const made = (
  others: Readonly<Record<string, readonly [classType: string, inputs: Inputs]>> = {},
  specs: Readonly<Record<string, NodeSpec.NodeSpec>> = {}
) =>
  Recipe.make(
    nodes({
      "3": ["KSampler", sampler],
      "4": ["CheckpointLoaderSimple", { ckpt_name: "clients/acme/dream_v8.safetensors" }],
      "5": ["EmptyLatentImage", { width: 512, height: 512, batch_size: 1 }],
      "6": ["CLIPTextEncode", { text: "a red fox", clip: ["4", 1] }],
      "7": ["CLIPTextEncode", { text: "blurry", clip: ["4", 1] }],
      "8": ["VAEDecode", { samples: ["3", 0], vae: ["4", 2] }],
      "9": ["SaveImage", { filename_prefix: "fox", images: ["8", 0] }],
      ...others
    }),
    specs
  )

const usual = { steps: 20, cfg: 8, sampler: "euler", scheduler: "normal", denoise: 1 }

/** With a model that goes through a switch of this class. */
const through = (classType: string, value: Inputs) =>
  made({
    "3": ["KSampler", { ...sampler, steps: ["31", 0], model: ["30", 0] }],
    "12": ["UNETLoader", { unet_name: "turbo.safetensors" }],
    "30": [classType, { ...value, on_false: ["4", 0], on_true: ["12", 0] }],
    "31": ["ComfySwitchNode", { switch: ["32", 0], on_false: 20, on_true: 4 }],
    "32": ["PrimitiveBoolean", { value: true }]
  })

/** The prompt found for this text. */
const prompt = (text: unknown, others: Readonly<Record<string, readonly [string, Inputs]>> = {}) =>
  made({ "6": ["CLIPTextEncode", { text, clip: ["4", 1] }], ...others }).prompt

/** The prompt of two texts, the second of which is from here. */
const combined = (from: unknown) =>
  made({
    "3": ["KSampler", { ...sampler, positive: ["10", 0] }],
    "10": ["ConditioningCombine", { conditioning_1: ["6", 0], conditioning_2: from }],
    "11": ["CLIPTextEncode", { text: "in snow", clip: ["4", 1] }],
    "12": ["ImpactSwitch", { select: 1, input1: ["11", 0] }]
  }).prompt

/** The models found where a checkpoint has this name. */
const modelsFrom = (name: string) => made({ "4": ["CheckpointLoaderSimple", { ckpt_name: name }] }).models

// A text joined to itself.
const join = (from: string) =>
  ["StringConcatenate", { string_a: [from, 0], string_b: [from, 0], delimiter: "" }] as const

// Sixty nodes, `100` to `159`, each made from the one before it.
const chain = <A>(first: A, next: (from: string) => A) =>
  Record.fromEntries(Array.makeBy(60, (index) => [`${100 + index}`, index === 0 ? first : next(`${99 + index}`)]))

describe("Recipe.make", () => {
  it("has the prompt, the model without its folder, the settings and the seed", () => {
    assert.deepStrictEqual(made(), {
      prompt: "a red fox",
      models: ["dream_v8"],
      loras: [],
      passes: [usual],
      seed: 7
    })
  })

  it.effect("reads the same with what ComfyUI says of the nodes as without", () =>
    Effect.map(specsOf(Samples.objectInfo), (specs) => assert.deepStrictEqual(made({}, specs), made()))
  )

  it("has the passes in the order they ran, with the seed and prompt of the first", () => {
    const {
      passes,
      prompt: first,
      seed
    } = made({
      "10": ["LatentUpscale", { samples: ["3", 0], width: 1024, height: 1024 }],
      "11": ["CLIPTextEncode", { text: "sharp", clip: ["4", 1] }],
      "12": [
        "KSampler",
        { ...sampler, seed: 9, steps: 10, denoise: 0.5, positive: ["11", 0], latent_image: ["10", 0] }
      ],
      "8": ["VAEDecode", { samples: ["12", 0], vae: ["4", 2] }]
    })
    assert.deepStrictEqual(passes, [usual, { ...usual, steps: 10, denoise: 0.5 }])
    assert.deepStrictEqual([first, seed], ["a red fox", 7])
  })

  it("tells only what is true either way when a pass may have begun the picture or gone on with it", () => {
    const second = (inputs: Inputs) =>
      made({
        "11": ["CLIPTextEncode", { text: "sharp", clip: ["4", 1] }],
        "12": [
          "KSampler",
          Record.filter({ ...sampler, seed: 9, latent_image: ["3", 0], ...inputs }, (value) => value !== undefined)
        ],
        "8": ["VAEDecode", { samples: ["12", 0], vae: ["4", 2] }],
        "40": ["FloatConstant", { number: 0.5 }],
        "41": ["BasicScheduler", { steps: 20, denoise: ["40", 0] }]
      })
    const unread: ReadonlyArray<Inputs> = [
      { denoise: ["40", 0] },
      { start_at_step: ["40", 0] },
      { add_noise: ["40", 0] },
      { sigmas: ["41", 0], denoise: undefined }
    ]
    for (const inputs of unread) {
      assert.deepStrictEqual(second({ ...inputs, positive: ["11", 0] }), { ...Recipe.empty, models: ["dream_v8"] })
      assert.strictEqual(second(inputs).prompt, "a red fox")
    }
    // Alone it began the picture, whatever the value is.
    const alone = made({ "3": ["KSampler", { ...sampler, denoise: ["40", 0] }], "40": ["FloatConstant", {}] })
    assert.deepStrictEqual([alone.prompt, alone.seed, alone.passes.length], ["a red fox", 7, 1])
  })

  it("leaves out what made a picture that another was made after", () => {
    const recipe = made({
      // The one saved starts from noise, and only looks at the first.
      "10": ["TextEncodeEdit", { prompt: "now in snow", image1: ["8", 0], clip: ["4", 1] }],
      "11": ["KSampler", { ...sampler, seed: 9, positive: ["10", 0] }],
      "12": ["VAEDecode", { samples: ["11", 0], vae: ["4", 2] }],
      "9": ["SaveImage", { filename_prefix: "fox", images: ["12", 0] }]
    })
    assert.deepStrictEqual([recipe.prompt, recipe.seed, recipe.passes.length], ["now in snow", 9, 1])
  })

  it("follows the parts of a sampler that is put together from nodes", () => {
    const recipe = made({
      "3": [
        "SamplerCustomAdvanced",
        { noise: ["20", 0], guider: ["21", 0], sampler: ["22", 0], sigmas: ["23", 0], latent_image: ["5", 0] }
      ],
      "20": ["RandomNoise", { noise_seed: 11 }],
      "21": ["BasicGuider", { model: ["4", 0], conditioning: ["24", 0] }],
      "22": ["KSamplerSelect", { sampler_name: "res_multistep" }],
      "23": ["BasicScheduler", { model: ["4", 0], scheduler: "simple", steps: 8, denoise: 1 }],
      "24": ["FluxGuidance", { guidance: 3.5, conditioning: ["6", 0] }]
    })
    assert.deepStrictEqual(recipe, {
      prompt: "a red fox",
      models: ["dream_v8"],
      loras: [],
      passes: [{ steps: 8, guidance: 3.5, sampler: "res_multistep", scheduler: "simple", denoise: 1 }],
      seed: 11
    })
  })

  it("counts the steps of noise that was written down", () => {
    const custom = { noise_seed: 3, cfg: 1, add_noise: true, model: ["4", 0], positive: ["6", 0], negative: ["7", 0] }
    const { passes } = made({
      "3": ["SamplerCustom", { ...custom, sampler: ["22", 0], sigmas: ["23", 0], latent_image: ["5", 0] }],
      "22": ["KSamplerSelect", { sampler_name: "euler" }],
      "23": ["ManualSigmas", { sigmas: "1., 0.99, 0.5, 1e-2, 0.0" }]
    })
    assert.deepStrictEqual(passes, [{ steps: 4, cfg: 1, sampler: "euler" }])
  })

  it("takes the side of ComfyUI's switch that ran, and none of another's", () => {
    assert.deepStrictEqual(through("ComfySwitchNode", { switch: ["32", 0] }).models, ["turbo"])
    assert.deepStrictEqual(through("ComfySwitchNode", { switch: false }).models, ["dream_v8"])
    assert.deepStrictEqual(through("ComfySwitchNode", { switch: ["6", 0] }).models, [])
    assert.deepStrictEqual(through("ImpactSwitch", { select: 1 }).models, [])
    assert.strictEqual(through("ImpactSwitch", { select: 1 }).passes[0]?.steps, 4)
  })

  it("has the LoRAs that were on, in the order they were put on", () => {
    const { loras } = made({
      "3": ["KSampler", { ...sampler, model: ["13", 0] }],
      "10": [
        "LoraLoader",
        { model: ["4", 0], clip: ["4", 1], lora_name: "a/first.safetensors", strength_model: 0.8, strength_clip: 1 }
      ],
      "11": ["LoraLoaderModelOnly", { model: ["10", 0], lora_name: "none.safetensors", strength_model: 0 }],
      "12": [
        "Power Lora Loader (rgthree)",
        {
          model: ["11", 0],
          lora_1: { on: true, lora: "second.safetensors", strength: 0.5 },
          lora_2: { on: false, lora: "off.safetensors", strength: 1 }
        }
      ],
      "13": [
        "LoadLoraModel",
        {
          model: ["12", 0],
          "loras.0.lora_name": "third.safetensors",
          "loras.0.strength": 1,
          "loras.0.enabled": true,
          "loras.1.lora_name": "off.safetensors",
          "loras.1.strength": 1,
          "loras.1.enabled": false
        }
      ]
    })
    assert.deepStrictEqual(loras, [
      { name: "first", strength: 0.8 },
      { name: "second", strength: 0.5 },
      { name: "third", strength: 1 }
    ])
  })

  it("has a prompt only when all of its text is known", () => {
    assert.strictEqual(prompt(["40", 0], { "40": ["PrimitiveStringMultiline", { value: " a cat " }] }), "a cat")
    assert.strictEqual(prompt(["40", 0], { "40": ["Text Multiline", { text: "a cat" }] }), "a cat")
    const joined = ["StringConcatenate", { string_a: "a cat", string_b: ["41", 0], delimiter: ", " }] as const
    assert.strictEqual(
      prompt(["40", 0], { "40": joined, "41": ["PrimitiveString", { value: "asleep" }] }),
      "a cat, asleep"
    )
    assert.isUndefined(prompt(["40", 0], { "40": joined, "41": ["AskModel", { prompt: "describe a cat" }] }))
    // This one is asked for a prompt, and is given one that says so.
    assert.isUndefined(prompt(["40", 0], { "40": ["AskModel", { prompt: "write a prompt", model: "gpt" }] }))
    assert.isUndefined(prompt(["40", 0], { "40": ["LoadText", { file: "prompts/secret.txt" }] }))
    assert.isUndefined(prompt("  "))
  })

  it("does not take a negative prompt for the prompt", () => {
    const both = { positive: ["6", 0], negative: ["7", 0], strength: 1 }
    const recipe = made({
      "3": ["KSampler", { ...sampler, positive: ["10", 0], negative: ["10", 1] }],
      "10": ["ControlNetApplyAdvanced", both]
    })
    assert.strictEqual(recipe.prompt, "a red fox")
    assert.isUndefined(
      made({
        "3": ["KSampler", { ...sampler, positive: ["10", 0] }],
        "10": ["ConditioningZeroOut", { conditioning: ["7", 0] }]
      }).prompt
    )
  })

  it("has no half of a prompt", () => {
    assert.strictEqual(combined(["11", 0]), "a red fox\nin snow")
    assert.isUndefined(combined(["12", 0]))
  })

  it.effect("has the prompt and the model of a partner's node, and no seed", () =>
    Effect.gen(function* () {
      const specs = yield* specsOf({
        MakeImage: {
          input: { required: { prompt: ["STRING", {}], model: [["studio-2"], {}], seed: ["INT", {}] } },
          output: ["IMAGE"],
          output_name: ["IMAGE"],
          name: "MakeImage",
          display_name: "Studio Image",
          description: "",
          category: "api",
          output_node: false,
          python_module: "comfy_api_nodes",
          api_node: true
        }
      })
      const ran = (inputs: Inputs) =>
        Recipe.make(
          nodes({ "1": ["MakeImage", inputs], "2": ["SaveImage", { filename_prefix: "a", images: ["1", 0] }] }),
          specs
        )
      const none = { loras: [], passes: [] }
      assert.deepStrictEqual(ran({ prompt: "a red fox", model: "studio-2", seed: 4 }), {
        ...none,
        prompt: "a red fox",
        models: ["studio-2"]
      })
      assert.deepStrictEqual(ran({ prompt: "a red fox", seed: 4 }), {
        ...none,
        prompt: "a red fox",
        models: ["Studio Image"]
      })
    })
  )

  it("tells of a picture put together from several what made all of them", () => {
    const recipe = made({
      "11": ["KSampler", { ...sampler, seed: 9, positive: ["12", 0] }],
      "12": ["CLIPTextEncode", { text: "a grey wolf", clip: ["4", 1] }],
      "13": ["VAEDecode", { samples: ["11", 0], vae: ["4", 2] }],
      "14": ["ImageStitch", { image1: ["8", 0], image2: ["13", 0] }],
      "9": ["SaveImage", { filename_prefix: "both", images: ["14", 0] }]
    })
    assert.deepStrictEqual(recipe, { models: ["dream_v8"], loras: [], passes: [usual] })
  })

  it("tells nothing of all pictures when it knows nothing of one", () => {
    const loaded = {
      "20": ["LoadImage", { image: "photo.png" }],
      "21": ["SaveImage", { filename_prefix: "photo", images: ["20", 0] }]
    } as const
    assert.deepStrictEqual(made(loaded), Recipe.empty)
    const ran = nodes({ ...loaded, "3": ["KSampler", sampler] })
    assert.deepStrictEqual(Recipe.make(ran, {}, ["21"]), Recipe.empty)
    assert.deepStrictEqual(Recipe.make(ran, {}, ["missing"]), Recipe.empty)
  })

  it("takes no address on the web for a model, which can have a key in it", () => {
    assert.deepStrictEqual(modelsFrom("https://example.com/m?token=abc"), [])
    assert.deepStrictEqual(modelsFrom("m.safetensors?token=abc"), [])
    assert.deepStrictEqual(modelsFrom("sub/m.safetensors"), ["m"])
  })

  it("leaves out a seed that a number of JSON cannot hold", () => {
    assert.isUndefined(made({ "3": ["KSampler", { ...sampler, seed: 2 ** 64 }] }).seed)
  })

  it("has of several pictures what is true of all", () => {
    const recipe = made({
      "11": ["KSampler", { ...sampler, seed: 9 }],
      "12": ["VAEDecode", { samples: ["11", 0], vae: ["4", 2] }],
      "13": ["SaveImage", { filename_prefix: "other", images: ["12", 0] }]
    })
    assert.deepStrictEqual(recipe, { prompt: "a red fox", models: ["dream_v8"], loras: [], passes: [usual] })
  })

  it("tells nothing of a workflow that makes no picture, goes round, or lacks a node", () => {
    assert.deepStrictEqual(Recipe.make({}, {}), Recipe.empty)
    assert.deepStrictEqual(made({ "9": ["SaveAudio", { audio: ["8", 0] }] }), Recipe.empty)
    assert.deepStrictEqual(made({ "8": ["ImageBlend", { image1: ["8", 0], image2: ["99", 0] }] }), Recipe.empty)
    const round = made({
      "3": ["KSampler", { ...sampler, model: ["4", 0], steps: ["30", 0], positive: ["31", 0] }],
      "4": ["ModelSamplingFlux", { model: ["4", 0] }],
      "30": ["PrimitiveInt", { value: ["30", 0] }],
      "31": ["ConditioningConcat", { conditioning_to: ["31", 0], conditioning_from: ["6", 0] }]
    })
    assert.deepStrictEqual([round.models, round.passes[0]?.steps, round.prompt], [[], undefined, "a red fox"])
  })

  it("comes to an end where texts, switches and guiders lead to themselves, or double at each node", () => {
    assert.isUndefined(prompt(["40", 0], { "40": join("40") }))
    assert.isUndefined(
      prompt(
        ["159", 0],
        chain<readonly [string, Inputs]>(["PrimitiveString", { value: "fox" }], (from) => join(from))
      )
    )
    const switched = made({
      ...chain<readonly [string, Inputs]>(["PrimitiveBoolean", { value: true }], (from) => [
        "ComfySwitchNode",
        { switch: [from, 0], on_true: [from, 0], on_false: false }
      ]),
      "3": ["KSampler", { ...sampler, add_noise: ["159", 0] }]
    })
    assert.strictEqual(switched.seed, 7)
    const guided = made({
      "3": ["SamplerCustomAdvanced", { guider: ["41", 0], sampler: ["42", 0], latent_image: ["5", 0] }],
      "41": ["LoopGuider", { guider: ["41", 0] }],
      "42": ["KSamplerSelect", { sampler_name: "euler" }]
    })
    assert.strictEqual(guided.passes[0]?.sampler, "euler")
  })
})

describe("Recipe.makersOf", () => {
  const all = nodes({
    "1": ["LoadImage", { image: "photo.png" }],
    "2": ["SaveImage", { images: ["1", 0], filename_prefix: "in/fox" }],
    "3": ["SaveImage", { images: ["1", 0], filename_prefix: "%date:yyyy/MM%/fox_%seed%" }],
    "4": ["SaveImage", { images: ["1", 0], filename_prefix: "owl" }],
    "5": ["PreviewImage", { images: ["1", 0] }],
    "6": ["PreviewAny", { source: ["1", 0] }],
    "7": ["SaveAudio", { audio: ["9", 0], filename_prefix: "audio/fox" }]
  })
  const linked = {
    ...all,
    ...nodes({
      "8": ["SaveImage", { images: ["1", 0], filename_prefix: ["9", 0] }],
      "9": ["NameMaker", {}],
      "10": ["SaveImage", { images: ["1", 0], filename_prefix: "%year%" }],
      "11": ["SaveImage", { images: ["12", 0], filename_prefix: "fox" }],
      "12": ["AnySwitch", { any_01: ["1", 0] }]
    })
  }

  it("has those that save a picture under a name like it", () => {
    assert.deepStrictEqual(Recipe.makersOf(all, {}, "fox_00001_.png"), ["2", "3"])
    assert.deepStrictEqual(Recipe.makersOf(all, {}, "owl_00001_.png"), ["4"])
  })

  it("has those that may have, for all that the workflow tells", () => {
    assert.deepStrictEqual(Recipe.makersOf(linked, {}, "owl_00001_.png"), ["4", "8", "10"])
    assert.deepStrictEqual(Recipe.makersOf(linked, {}, "fox_00001_.png"), ["2", "3", "8", "10", "11"])
  })

  it("has those that show a picture for a preview, and all that save one for a file that was renamed", () => {
    assert.deepStrictEqual(Recipe.makersOf(all, {}, "ComfyUI_temp_abcde_00001_.png"), ["5"])
    assert.deepStrictEqual(Recipe.makersOf(all, {}, "holiday.png"), ["2", "3", "4"])
    assert.deepStrictEqual(Recipe.makersOf({}, {}, "holiday.png"), [])
  })
})
