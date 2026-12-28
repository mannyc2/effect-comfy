import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, Schema } from "effect"
import { suggestNodes } from "../../src/internal/suggestNodes.ts"
import { Samples } from "../../src/testing/index.ts"
import { NodeSpec, NodeSuggestions } from "../../src/workflow/index.ts"
import { keepingLog } from "../telemetry.ts"

type Asked = Parameters<typeof suggestNodes>[1]

const decodeInfo = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)

const suggested = (asked: Asked, info: unknown = Samples.objectInfo) =>
  Effect.flatMap(Effect.orDie(decodeInfo(info)), (classes) => suggestNodes(classes, asked))

// The names of the inputs and of the outputs that an answer is about.
const answered = ({ inputs, outputs }: NodeSuggestions.Suggestions) => [
  Array.map(inputs, ({ name }) => name),
  Array.map(outputs, ({ name }) => name)
]

const answers = (asked: Asked, info?: unknown) => Effect.map(suggested(asked, info), (found) => answered(found))

const refused = (asked: Asked) =>
  Effect.map(Effect.flip(suggested(asked)), ({ choices, message, missing, slot }) => ({
    choices,
    message,
    missing,
    slot
  }))

// Pictures from a class of each kind, and what saves them.
const pictures = Record.map(
  {
    Decode: { output: ["IMAGE"] },
    Partner: { output: ["IMAGE"], api_node: true },
    Load: { output: ["IMAGE", "MASK", "MASK"] },
    Save: { input: { required: { images: ["IMAGE", {}] } } }
  },
  (given, name) => ({ name, input: {}, output: [], ...given })
)

// An option of a DynamicCombo, with an input that every other has too.
const option = (key: string, name: string) => ({
  key,
  inputs: { required: { image: ["IMAGE", {}], [name]: ["MASK", {}] } }
})

const resize = {
  Resize: {
    name: "Resize",
    output: [],
    input: {
      required: {
        how: ["COMFY_DYNAMICCOMBO_V3", { options: [option("a", "one"), option("b", "two")] }],
        however: ["MASK", {}]
      }
    }
  }
}

// Two options that add an input of the same name, which one of them requires.
const picture = { image: ["IMAGE", {}] }
const either = {
  Either: {
    name: "Either",
    output: [],
    input: {
      required: {
        how: [
          "COMFY_DYNAMICCOMBO_V3",
          {
            options: [
              { key: "a", inputs: { optional: picture } },
              { key: "b", inputs: { required: picture } }
            ]
          }
        ],
        plain: ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "a" }, { key: "b" }] }]
      }
    }
  }
}

// Two options that add an input of the same name, with another type.
const strength = (key: string, type: string) => ({ key, inputs: { required: { strength: [type, {}] } } })

const growing = {
  Batch: {
    name: "Batch",
    output: ["IMAGE", "IMAGE", "IMAGE"],
    output_name: ["a", "b", "1"],
    input: {
      required: {
        images: [
          "COMFY_AUTOGROW_V3",
          { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 2, max: 50 } }
        ],
        loras: [
          "COMFY_DYNAMICGROUP_V3",
          { template: { required: { model: ["MODEL"], name: ["STRING", {}] } }, min: 1, max: 4 }
        ],
        mode: ["COMFY_DYNAMICCOMBO_V3", { options: [strength("a", "FLOAT"), strength("b", "INT")] }],
        points: ["TRACKS", { socketless: true }]
      }
    }
  }
}

// The number of the output that is asked for by a name or a number.
const slotOf = (output: string) =>
  Effect.map(suggested({ nodeClass: "Batch", output }, growing), ({ outputs }) =>
    Array.map(outputs, ({ slot }) => slot)
  )

const partners = (found: ReadonlyArray<NodeSuggestions.Source>) =>
  Array.map(
    Array.filter(found, ({ apiNode }) => apiNode === true),
    ({ classType }) => classType
  )

describe("suggestNodes", () => {
  it.effect("answers for each output, and for each input that has no widget", () =>
    Effect.gen(function* () {
      const found = yield* suggested({ nodeClass: "KSampler" })
      assert.deepStrictEqual(answered(found), [["model", "positive", "negative", "latent_image"], ["LATENT"]])
      const { inputs, outputs } = found
      assert.deepStrictEqual(
        Array.map(inputs, ({ required, type }) => [type, required]),
        [
          ["MODEL", true],
          ["CONDITIONING", true],
          ["CONDITIONING", true],
          ["LATENT", true]
        ]
      )
      assert.deepStrictEqual(
        Array.map(inputs, ({ from }) => Array.map(from, ({ classType, output, slot }) => [classType, output, slot])),
        [
          [["CheckpointLoaderSimple", "MODEL", 0]],
          [["CLIPTextEncode", "CONDITIONING", 0]],
          [["CLIPTextEncode", "CONDITIONING", 0]],
          [
            ["EmptyLatentImage", "LATENT", 0],
            ["KSampler", "LATENT", 0]
          ]
        ]
      )
      assert.deepStrictEqual(
        Array.map(outputs, ({ slot, to, type }) => [
          slot,
          type,
          Array.map(to, ({ classType, displayName, input }) => [classType, displayName, input])
        ]),
        [
          [
            0,
            "LATENT",
            [
              ["VAEDecode", "VAE Decode", "samples"],
              ["KSampler", "KSampler", "latent_image"],
              ["ExampleDynamic", "ExampleDynamic", "anything"]
            ]
          ]
        ]
      )
    })
  )

  it.effect("says how many workflows link the two, and none where only the types fit", () =>
    Effect.gen(function* () {
      const { outputs } = yield* suggested({ nodeClass: "KSampler" })
      const seen = Array.flatMap(outputs, ({ to }) => Array.map(to, (target) => target.seen))
      assert.isAbove(seen[0] ?? 0, 100)
      assert.strictEqual(seen[2], 0)
    })
  )

  it.effect("offers what the types fit where the counts can't be loaded, and says so in the log", () =>
    Effect.gen(function* () {
      const { keep, lines } = keepingLog()
      const info = yield* decodeInfo(Samples.objectInfo)
      const notLoaded = Effect.fail(new NodeSuggestions.LinksNotLoaded({ cause: "Failed to fetch" }))
      const { outputs } = yield* keep(suggestNodes(info, { nodeClass: "KSampler", output: "LATENT" }, notLoaded))
      assert.deepStrictEqual(
        Array.flatMap(outputs, ({ to }) => Array.map(to, ({ classType, input, seen }) => [classType, input, seen])),
        [
          ["KSampler", "latent_image", 0],
          ["VAEDecode", "samples", 0],
          ["ExampleDynamic", "anything", 0]
        ]
      )
      assert.lengthOf(lines, 1)
      assert.include(lines[0], "level=WARN")
      assert.include(lines[0], "SuggestNodes ranks by the types of the nodes alone")
      assert.include(lines[0], "The table of how often workflows link two nodes could not be loaded")
    })
  )

  it.effect("answers for the input or the output asked for alone, also one with a widget", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* answers({ nodeClass: "KSampler", input: "positive" }), [["positive"], []])
      assert.deepStrictEqual(yield* answers({ nodeClass: "KSampler", input: "sampler_name" }), [["sampler_name"], []])
      assert.deepStrictEqual(yield* answers({ nodeClass: "KSampler", output: "LATENT" }), [[], ["LATENT"]])
      assert.deepStrictEqual(yield* answers({ nodeClass: "CheckpointLoaderSimple", output: "2" }), [[], ["VAE"]])
      assert.deepStrictEqual(yield* answers({ nodeClass: "KSampler", input: "model", output: "0" }), [
        ["model"],
        ["LATENT"]
      ])
      // Of two outputs with one name the first, and the other by its number.
      for (const [output, slot] of [
        ["MASK", 1],
        ["2", 2]
      ] as const) {
        const { outputs } = yield* suggested({ nodeClass: "Load", output }, pictures)
        assert.deepStrictEqual(
          Array.map(outputs, (each) => each.slot),
          [slot]
        )
      }
    })
  )

  it.effect("answers for every input that the one asked for holds, each of them once", () =>
    Effect.gen(function* () {
      const held = ["how.image", "how.one", "how.two"]
      assert.deepStrictEqual(yield* answers({ nodeClass: "Resize", input: "how" }, resize), [held, []])
      assert.deepStrictEqual(yield* answers({ nodeClass: "Resize", input: "how.two" }, resize), [["how.two"], []])
      assert.deepStrictEqual(yield* answers({ nodeClass: "Resize" }, resize), [[...held, "however"], []])
    })
  )

  it.effect("requires an input that one of its options requires, and suggests nothing where no link can go", () =>
    Effect.gen(function* () {
      const { inputs } = yield* suggested({ nodeClass: "Either" }, either)
      assert.deepStrictEqual(
        Array.map(inputs, ({ name, required }) => [name, required]),
        [["how.image", true]]
      )
      const plain = yield* suggested({ nodeClass: "Either", input: "plain" }, { ...either, ...pictures })
      assert.deepStrictEqual(plain, {
        inputs: [{ name: "plain", type: "COMFY_DYNAMICCOMBO_V3", required: true, from: [] }],
        outputs: []
      })
    })
  )

  it.effect("answers for any copy of a list and any row of a group, and for the first when none is named", () =>
    Effect.gen(function* () {
      const inputs = (input?: string) => Effect.map(answers({ nodeClass: "Batch", input }, growing), ([names]) => names)
      assert.deepStrictEqual(yield* inputs(), ["images.image0", "loras.0.model"])
      assert.deepStrictEqual(yield* inputs("images"), ["images.image0"])
      assert.deepStrictEqual(yield* inputs("images.image49"), ["images.image49"])
      assert.deepStrictEqual(yield* inputs("loras.3"), ["loras.3.model", "loras.3.name"])
      assert.deepStrictEqual(yield* inputs("loras.1.name"), ["loras.1.name"])
      const { missing, slot } = yield* Effect.flip(suggested({ nodeClass: "Batch", input: "images.image50" }, growing))
      assert.deepStrictEqual([missing, slot], ["input", "images.image50"])
    })
  )

  it.effect("answers for an input whose class says not to link it, and for each type of one, when it is named", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* answers({ nodeClass: "Batch", input: "points" }, growing), [["points"], []])
      const { inputs } = yield* suggested({ nodeClass: "Batch", input: "mode.strength" }, growing)
      assert.deepStrictEqual(
        Array.map(inputs, ({ name, type }) => [name, type]),
        [
          ["mode.strength", "FLOAT"],
          ["mode.strength", "INT"]
        ]
      )
    })
  )

  it.effect("reads an output's name before its number", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* slotOf("1"), [2])
      assert.deepStrictEqual(yield* slotOf("0"), [0])
    })
  )

  it.effect("gives five nodes, or as many as asked for, and leaves out partner nodes when asked to", () =>
    Effect.gen(function* () {
      const many = Record.fromEntries(
        Array.makeBy(9, (index) => [`Load${index}`, { name: `Load${index}`, input: {}, output: ["IMAGE"] }] as const)
      )
      const count = (asked: Omit<Asked, "nodeClass">) =>
        Effect.map(suggested({ nodeClass: "Save", ...asked }, { ...pictures, ...many }), ({ inputs }) =>
          Array.flatMap(inputs, ({ from }) => from)
        )
      assert.lengthOf(yield* count({}), 5)
      assert.lengthOf(yield* count({ limit: 2 }), 2)
      const all = yield* count({ limit: 100 })
      assert.lengthOf(all, 12)
      assert.deepStrictEqual(partners(all), ["Partner"])
      const local = yield* count({ limit: 100, localOnly: true })
      assert.lengthOf(local, 11)
      assert.deepStrictEqual(partners(local), [])
    })
  )

  it.effect("says what to ask for instead of a class, an input or an output that is not there", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* refused({ nodeClass: "KSamplr" }), {
        missing: "class",
        slot: undefined,
        choices: ["KSampler"],
        message: 'ComfyUI has no node class "KSamplr". Did you mean KSampler?'
      })
      assert.deepStrictEqual(yield* refused({ nodeClass: "toString" }), {
        missing: "class",
        slot: undefined,
        choices: [],
        message: 'ComfyUI has no node class "toString". SearchNodes finds one by its name or by what it does.'
      })
      assert.deepStrictEqual(yield* refused({ nodeClass: "VAEDecode", input: "latent" }), {
        missing: "input",
        slot: "latent",
        choices: ["samples", "vae"],
        message: 'VAEDecode has no input "latent". Its inputs: samples, vae.'
      })
      assert.deepStrictEqual(yield* refused({ nodeClass: "VAEDecode", output: "1" }), {
        missing: "output",
        slot: "1",
        choices: ["IMAGE"],
        message: 'VAEDecode has no output "1". Its outputs: IMAGE.'
      })
      const { message } = yield* refused({ nodeClass: "SaveImage", output: "IMAGE" })
      assert.strictEqual(message, 'SaveImage has no output "IMAGE". Its outputs: none.')
    })
  )
})
