/**
 * What `comfy codegen` writes for each kind of input that a class declares. The
 * inputs with a widget of the editor's own are in `Widgets`, those that take
 * links of several types in `LinkTypes`, and lists of choices in `MultiCombo`.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, String } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import { classOf } from "../classes.ts"
import { classWritten, inputsWritten } from "./written.ts"

type Row = readonly [what: string, declared: unknown, code: string]

const combo = (options: ReadonlyArray<unknown>, settings: Readonly<Record<string, unknown>> = {}) => [
  "COMBO",
  { options, ...settings }
]

const image = { image: ["IMAGE", {}] }

const autogrow = (template: Readonly<Record<string, unknown>>) => ["COMFY_AUTOGROW_V3", { template }]

describe("An input of a class", () => {
  it.effect.each<Row>([
    ["a link", ["IMAGE", { tooltip: "A picture" }], 'Graph.link("IMAGE")'],
    ["a link of either of two types", ["IMAGE,MASK", {}], 'Graph.link("IMAGE", "MASK")'],
    ["a link of any type", ["*", {}], 'Graph.link("*")'],
    ["a text", ["STRING", { multiline: true }], "Graph.string()"],
    ["a text with a default", ["STRING", { default: "ComfyUI" }], 'Graph.string({ default: "ComfyUI" })'],
    ["a switch that is off", ["BOOLEAN", { default: false }], "Graph.boolean({ default: false })"],
    [
      "a number with its range",
      ["FLOAT", { default: 1, min: 0.01, max: 8, step: 0.01 }],
      "Graph.float({ default: 1, min: 0.01, max: 8 })"
    ],
    // ComfyUI's 2^64 - 1, which JSON gives as 2^64, read as the nearest number within it.
    [
      "a seed, which the editor changes after each run",
      ["INT", { default: 0, min: 0, max: Number("18446744073709551615"), control_after_generate: true }],
      "Graph.int({ default: 0, min: 0, max: 18446744073709549568, control: true })"
    ],
    [
      "a number shown as a socket, whose default no one sends",
      ["INT", { default: 3, forceInput: true }],
      "Graph.int()"
    ],
    ["one that cannot be read", [42], 'Graph.opaque("unknown")']
  ])("is written as %s", ([, declared, code]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(inputsWritten(yield* classOf("Made", { it: declared })), { it: code })
      assert.deepStrictEqual(inputsWritten(yield* classOf("Made", {}, { optional: { it: declared } })), {
        it: `Graph.optional(${code})`
      })
    })
  )

  it.effect.each<Row>([
    ["at its first, as the editor does", combo(["a", "b"]), 'Graph.combo(["a", "b"], { default: "a" })'],
    ["at its default", combo(["a", "b"], { default: "b" }), 'Graph.combo(["a", "b"], { default: "b" })'],
    [
      "at its first when the default is an empty one",
      combo(["a", ""], { default: "" }),
      'Graph.combo(["a", ""], { default: "a" })'
    ],
    ["at its first when the default is 0", combo([1, 0], { default: 0 }), "Graph.combo([1, 0], { default: 1 })"],
    // The server refuses the default, and `Graph.combo` would not compile with it.
    ["nowhere when the default is no choice", combo(["a", "b"], { default: "c" }), 'Graph.combo(["a", "b"])'],
    ["nowhere when the default is a choice as text", combo([1, 2], { default: "1" }), "Graph.combo([1, 2])"],
    ["at Python's None", combo([null, true, "a"]), 'Graph.combo([null, true, "a"], { default: null })'],
    ["at a number past what is exact", combo([2 ** 64]), `Graph.combo([${2n ** 64n}], { default: ${2n ** 64n} })`],
    ["written the old way", [["a", "b"], { default: "b" }], 'Graph.combo(["a", "b"], { default: "b" })']
  ])("starts a choice %s", ([, declared, code]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(inputsWritten(yield* classOf("Made", { it: declared })), { it: code })
    })
  )

  it.effect.each<readonly [what: string, choices: ReadonlyArray<string>, isFile: boolean]>([
    ["a model", ["sdxl.safetensors"], true],
    ["a model in a folder", ["SD1.5/model.safetensors"], true],
    ["a model in a folder, as Windows writes it", ["SD1.5\\model.ckpt"], true],
    ["a model besides none", ["None", "embedding.pt"], true],
    ["nothing", [], true],
    // Fixed lists of SetUnionControlNetType, FluxKontextMultiReferenceLatentMethod and KlingTextToVideoNode.
    ["a choice with slashes in it", ["auto", "hed/pidi/scribble/ted"], false],
    ["a choice with one slash", ["offset", "uxo/uno"], false],
    ["a choice with slashes and numbers", ["pro mode / 5s duration / kling-v2-5-turbo"], false],
    ["versions", ["SD1.x", "SD2.x", "v1.5", "2.0"], false]
  ])("is a file of the server's when its list has %s: $isFile", ([, choices, isFile]) =>
    Effect.gen(function* () {
      const { it: code = "" } = inputsWritten(yield* classOf("Made", { it: combo(choices) }))
      assert.match(code, isFile ? /^Graph\.file\(\)$/u : /^Graph\.combo\(/u)
    })
  )

  it.effect("is a file of a kind to upload when its class says so", () =>
    Effect.gen(function* () {
      const LoadImage = yield* classOf("LoadImage", { image: combo(["cat.png"], { image_upload: true }) })
      assert.deepStrictEqual(inputsWritten(LoadImage), { image: 'Graph.file({ upload: "image" })' })
    })
  )

  // Two of ComfyUI's own classes list more than the files they find, so no list of theirs is empty.
  it.effect.each<readonly [classType: string, input: string, fixed: ReadonlyArray<string>]>([
    ["TrainLoraNode", "existing_lora", ["[None]"]],
    ["VAELoader", "vae_name", ["pixel_space"]],
    ["VAELoader", "vae_name", ["taesd", "pixel_space"]]
  ])("is a file for %s, whose module is the same whatever files the server has", ([classType, input, fixed]) =>
    Effect.gen(function* () {
      const hashOf = (choices: ReadonlyArray<string>) =>
        Effect.map(
          classOf(classType, { [input]: combo(choices) }),
          (spec) => NodeCodegen.generate({ [classType]: spec }).hashes[classType]
        )
      assert.deepStrictEqual(inputsWritten(yield* classOf(classType, { [input]: combo(fixed) })), {
        [input]: "Graph.file()"
      })
      assert.strictEqual(yield* hashOf(fixed), yield* hashOf(["made-up.safetensors", ...fixed]))
      // Another class's list of such names is as fixed as it looks.
      const { [input]: other = "" } = inputsWritten(yield* classOf("Made", { [input]: combo(fixed) }))
      assert.match(other, /^Graph\.combo\(/u)
    })
  )
})

describe("An input that expands into others", () => {
  it.effect.each<Row>([
    [
      "a DynamicCombo with the inputs of each option, one within another",
      [
        "COMFY_DYNAMICCOMBO_V3",
        {
          options: [
            { key: "png", inputs: { required: { bit_depth: combo(["8-bit", "16-bit"]) } } },
            {
              key: "avif",
              inputs: {
                required: {
                  save_mode: [
                    "COMFY_DYNAMICCOMBO_V3",
                    { options: [{ key: "still images", inputs: { required: {} } }, { key: "animated" }] }
                  ]
                },
                optional: { crf: ["INT", { default: 18, min: 1 }] }
              }
            }
          ]
        }
      ],
      'Graph.dynamicCombo({ png: { bit_depth: Graph.combo(["8-bit", "16-bit"], { default: "8-bit" }) }, avif: { save_mode: Graph.dynamicCombo({ "still images": {}, animated: {} }), crf: Graph.optional(Graph.int({ default: 18, min: 1 })) } })'
    ],
    [
      "an option whose key comes twice once, as the first, which ComfyUI reads",
      [
        "COMFY_DYNAMICCOMBO_V3",
        {
          options: [
            { key: "png", inputs: { required: { level: ["INT", {}] } } },
            { key: "png", inputs: { required: { other: ["INT", {}] } } }
          ]
        }
      ],
      "Graph.dynamicCombo({ png: { level: Graph.int() } })"
    ],
    [
      "an option whose input is both needed and optional once, as needed",
      [
        "COMFY_DYNAMICCOMBO_V3",
        { options: [{ key: "png", inputs: { required: { level: ["INT", {}] }, optional: { level: ["FLOAT", {}] } } }] }
      ],
      "Graph.dynamicCombo({ png: { level: Graph.int() } })"
    ],
    [
      "an Autogrow with numbered copies",
      autogrow({ input: { required: image }, prefix: "image", min: 2, max: 50 }),
      'Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 50 }, min: 2 })'
    ],
    [
      "an Autogrow with named copies, which ComfyUI shows as sockets",
      autogrow({
        input: { required: { value: ["FLOAT", { default: 0, forceInput: true }] } },
        names: ["a", "b"],
        min: 0
      }),
      'Graph.autogrow(Graph.float(), { names: ["a", "b"], min: 0 })'
    ],
    [
      "an Autogrow with copies that may be left out",
      autogrow({ input: { required: {}, optional: image }, prefix: "image_", min: 1, max: 4 }),
      'Graph.autogrow(Graph.optional(Graph.link("IMAGE")), { names: { prefix: "image_", max: 4 }, min: 1 })'
    ],
    [
      "a DynamicGroup with its fields and rows",
      [
        "COMFY_DYNAMICGROUP_V3",
        {
          template: {
            required: { lora_name: combo([]), strength: ["FLOAT", { default: 1, tooltip: "How strongly" }] }
          },
          min: 1,
          max: 20,
          group_name: "LoRA"
        }
      ],
      "Graph.dynamicGroup({ lora_name: Graph.file(), /** How strongly */ strength: Graph.float({ default: 1 }) }, { min: 1, max: 20 })"
    ],
    [
      "a DynamicGroup that does not say how many rows",
      ["COMFY_DYNAMICGROUP_V3", { template: { required: { x: ["INT", { default: 0 }] } } }],
      "Graph.dynamicGroup({ x: Graph.int({ default: 0 }) }, { min: 0, max: 20 })"
    ],
    [
      "one that cannot be read, here for want of a minimum",
      autogrow({ input: { required: image }, prefix: "image" }),
      'Graph.dynamic("COMFY_AUTOGROW_V3")'
    ]
  ])("is written as %s", ([, declared, code]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(inputsWritten(yield* classOf("Made", { it: declared })), { it: code })
      // Only a DynamicCombo is optional as other inputs are: ComfyUI asks for
      // the copies and rows that a minimum says, whichever the input is.
      assert.deepStrictEqual(inputsWritten(yield* classOf("Made", {}, { optional: { it: declared } })), {
        it: String.startsWith(code, "Graph.dynamicCombo(") ? `Graph.optional(${code})` : code
      })
    })
  )
})

describe("A class", () => {
  it.effect("is written with its title, inputs, tooltips and outputs, an item a line", () =>
    Effect.gen(function* () {
      const spec = yield* classOf(
        "ImageScaleBy",
        {
          image: ["IMAGE", {}],
          upscale_method: combo(["nearest-exact", "bilinear", "area"]),
          format: [
            "COMFY_DYNAMICCOMBO_V3",
            { options: [{ key: "png", inputs: { required: { level: ["INT", {}] } } }, { key: "exr" }] }
          ]
        },
        { optional: { mask: ["MASK", { tooltip: "Where to scale" }] }, output: ["IMAGE", "MASK"] }
      )
      assert.strictEqual(
        classWritten({ ...spec, displayName: "Upscale Image By" }),
        `export const ImageScaleBy = Graph.node("ImageScaleBy", {
  title: "Upscale Image By",
  inputs: {
    image: Graph.link("IMAGE"),
    upscale_method: Graph.combo(["nearest-exact", "bilinear", "area"], { default: "nearest-exact" }),
    format: Graph.dynamicCombo({
      png: {
        level: Graph.int()
      },
      exr: {}
    }),
    /** Where to scale */
    mask: Graph.optional(Graph.link("MASK"))
  },
  outputs: [
    ["IMAGE", "IMAGE"],
    ["MASK", "MASK"]
  ]
})`
      )
    })
  )

  it.effect("has an input that is both required and optional once, as the required one", () =>
    Effect.gen(function* () {
      // An object literal cannot have a key twice in TypeScript, and ComfyUI looks among the required ones first.
      const spec = yield* classOf("Twice", { image: ["IMAGE"] }, { optional: { image: ["MASK"] }, output: ["IMAGE"] })
      assert.strictEqual(
        classWritten(spec),
        `export const Twice = Graph.node("Twice", {
  inputs: {
    image: Graph.link("IMAGE")
  },
  outputs: [["IMAGE", "IMAGE"]]
})`
      )
    })
  )

  it.effect.each<readonly [what: string, names: ReadonlyArray<string>, written: ReadonlyArray<string>]>([
    ["its own", ["model", "clip"], ["model", "clip"]],
    ["its type when it has none", ["", "mask"], ["IMAGE", "mask"]],
    ["its slot too when an earlier one has its name", ["IMAGE", "IMAGE", "IMAGE"], ["IMAGE", "IMAGE_1", "IMAGE_2"]],
    // The third would be IMAGE_2, as the second is called.
    [
      "its slot again when that is an earlier one's name",
      ["IMAGE", "IMAGE_2", "IMAGE"],
      ["IMAGE", "IMAGE_2", "IMAGE_2_2"]
    ],
    ["its slot again when that is a later one's name", ["IMAGE", "IMAGE", "IMAGE_1"], ["IMAGE", "IMAGE_1_1", "IMAGE_1"]]
  ])("names an output by %s", ([, names, written]) =>
    Effect.gen(function* () {
      const spec = yield* classOf("Pick", {}, { output: Array.map(names, () => "IMAGE"), output_name: names })
      const outputs = Array.fromIterable(String.matchAll(classWritten(spec), /^ {4}\["(.*)", "IMAGE"\],?$/gmu))
      assert.deepStrictEqual(
        Array.map(outputs, ([, name = ""]) => name),
        written
      )
    })
  )
})
