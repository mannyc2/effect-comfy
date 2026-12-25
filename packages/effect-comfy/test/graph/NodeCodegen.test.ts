import { NodeServices } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Duration, Effect, FileSystem, Layer, Option, Path, Record, Schema, Stream, String } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { NodeCodegen } from "../../src/graph/index.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import { generatedFrom } from "../fixtures/nodes.ts"
import * as Recording from "../recorded/Recording.ts"
import { objectInfo } from "../../src/testing/Samples.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const specs = Schema.decodeUnknownEffect(Schema.Record(Schema.String, NodeSpec.NodeDefinition))(objectInfo).pipe(
  Effect.map((definitions) => NodeSpec.fromObjectInfo(definitions)),
  Effect.orDie
)

const spec = (classType: string, fields: Partial<NodeSpec.NodeSpec> = {}): NodeSpec.NodeSpec => ({
  classType,
  displayName: classType,
  module: "nodes",
  outputNode: false,
  inputs: [],
  hidden: [],
  outputs: [],
  ...fields
})

// A module's last declaration as `generate` writes it, with `hashes` as written.
const declaring = (hashes: string) => `export const generatedFrom = {\n  hashes: ${hashes}\n}\n`

const importFrom = new URL("../../src/graph/index.ts", import.meta.url).href

// Loads a generated module as Node does, with `Graph` from this package: a
// module that declares or exports a name twice fails here as it would there.
const load = (source: string) =>
  Effect.promise(
    (): Promise<unknown> => import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`)
  ).pipe(
    Effect.flatMap((module) => Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))(module)),
    Effect.orDie
  )

const decodeNode = Schema.decodeUnknownOption(Schema.Struct({ classType: Schema.String }))

// The class a module exports under `name`, if any. It is a function, whose own
// properties say what the class is.
const exportedClass = (exports: Readonly<Record<string, unknown>>, name: string) =>
  Option.map(
    Option.flatMap(Record.get(exports, name), (value) => decodeNode(Object.assign({}, value))),
    (node) => node.classType
  )

// A required choice input.
const choice = (name: string, options: ReadonlyArray<string | number>, initial?: string | number) => ({
  name,
  required: true,
  forceInput: false,
  spec: NodeSpec.InputSpec.cases.Combo.make({ options, default: initial, control: false })
})

// The module for a class whose outputs, all images, have these names.
const outputsOf = (names: ReadonlyArray<string>) =>
  NodeCodegen.generate({
    Pick: spec("Pick", { outputs: Array.map(names, (name) => ({ name, type: "IMAGE", isList: false })) })
  }).source

// The module for a server whose `TrainLoraNode` lists `names`: the LoRAs it has,
// then `[None]`, which ComfyUI always adds.
const trainerListing = (names: ReadonlyArray<string>) =>
  NodeCodegen.generate({
    TrainLoraNode: NodeSpec.fromDefinition("TrainLoraNode", {
      name: "TrainLoraNode",
      input: { required: { existing_lora: ["COMBO", { options: names, default: "[None]" }] } },
      output: ["LORA_MODEL"]
    })
  })

// The module for a server whose `VAELoader` lists `names`, and another class
// with an input of that name.
const vaeLoaderListing = (names: ReadonlyArray<string>) =>
  NodeCodegen.generate({
    VAELoader: NodeSpec.fromDefinition("VAELoader", {
      name: "VAELoader",
      input: { required: { vae_name: [names] } },
      output: ["VAE"]
    }),
    SpaceMode: spec("SpaceMode", { inputs: [choice("vae_name", names)] })
  })

// The generated declaration of one class: the module puts a blank line between them.
const declarationOf = (source: string, classType: string) =>
  Option.getOrElse(
    Array.findFirst(String.split(source, "\n\n"), (declaration) =>
      String.includes(declaration, `Graph.node("${classType}"`)
    ),
    () => ""
  )

// Never run: checked by the compiler. Options that may be missing are given
// as they are, under exactOptionalPropertyTypes, as Effect's options take them.
export const missingOptions = (comfyui: string | undefined, module: string | undefined) =>
  NodeCodegen.generate({}, { comfyui, importFrom: module })

describe("NodeCodegen", () => {
  it.effect("wrote fixtures/nodes.ts, which the Graph tests use, from fixtures/objectInfo.ts", () =>
    Effect.gen(function* () {
      // If this fails after a change to the generator, write the module again
      // with NodeCodegen.generate(specs, { importFrom: "../../src/graph/index.ts", comfyui: "0.46.0" }).
      const generated = NodeCodegen.generate(yield* specs, {
        importFrom: "../../src/graph/index.ts",
        comfyui: "0.46.0"
      })
      assert.deepStrictEqual(generatedFrom.hashes, generated.hashes)
      assert.strictEqual(generatedFrom.comfyui, "0.46.0")
    })
  )

  it.effect("writes links, values, fixed choices, server files and optional inputs", () =>
    Effect.gen(function* () {
      const { source } = NodeCodegen.generate(yield* specs)
      assert.include(source, 'import { Graph } from "effect-comfy/graph"')
      assert.strictEqual(
        declarationOf(source, "ImageScaleBy"),
        `export const ImageScaleBy = Graph.node("ImageScaleBy", {
  title: "Upscale Image By",
  inputs: {
    image: Graph.link("IMAGE"),
    upscale_method: Graph.combo(["nearest-exact", "bilinear", "area"], { default: "bilinear" }),
    scale_by: Graph.float({ default: 1, min: 0.01, max: 8 }),
    /** Fixture text: an optional mask. */
    mask: Graph.optional(Graph.link("MASK")),
    sharpen: Graph.optional(Graph.boolean({ default: false }))
  },
  outputs: [["IMAGE", "IMAGE"]]
})`
      )
      assert.include(
        declarationOf(source, "KSampler"),
        // ComfyUI's 2^64 - 1, which JSON gives as 2^64, read as the nearest number within it.
        "seed: Graph.int({ default: 0, min: 0, max: 18446744073709549568, control: true })"
      )
      assert.include(declarationOf(source, "CheckpointLoaderSimple"), "ckpt_name: Graph.file()")
      assert.include(declarationOf(source, "LoadImage"), 'image: Graph.file({ upload: "image" })')
      assert.include(declarationOf(source, "ExampleDynamic"), 'values: Graph.dynamic("COMFY_AUTOGROW_V3")')
      assert.include(declarationOf(source, "ExampleDynamic"), 'either: Graph.link("IMAGE", "MASK")')
    })
  )

  it("gives a value shown as a socket no default, and repeated output names their slot", () => {
    const { source } = NodeCodegen.generate({
      Pick: spec("Pick", {
        inputs: [
          {
            name: "count",
            required: true,
            forceInput: true,
            spec: NodeSpec.InputSpec.cases.Int.make({ default: 3, control: false })
          },
          {
            name: "extra key",
            required: false,
            forceInput: false,
            spec: NodeSpec.InputSpec.cases.Opaque.make({ type: "WEIRD" })
          }
        ],
        outputs: [
          { name: "IMAGE", type: "IMAGE", isList: false },
          { name: "IMAGE", type: "IMAGE", isList: false },
          { name: "", type: "MASK", isList: false }
        ]
      })
    })
    assert.include(source, "count: Graph.int(),")
    assert.include(source, '"extra key": Graph.optional(Graph.opaque("WEIRD"))')
    assert.include(
      source,
      `outputs: [
    ["IMAGE", "IMAGE"],
    ["IMAGE_1", "IMAGE"],
    ["MASK", "MASK"]
  ]`
    )
  })

  it("starts a choice where the editor does, and gives none whose default is not a choice", () => {
    const { source } = NodeCodegen.generate({
      Pick: spec("Pick", {
        inputs: [
          // `Graph.combo(["a", "b"], { default: "c" })` does not compile, and the server refuses "c".
          choice("stale", ["a", "b"], "c"),
          choice("number", [1, 2], "1"),
          // The editor skips an empty default (`if (inputSpec.default)`) and starts at the first choice.
          choice("empty", ["a", ""], ""),
          choice("zero", [1, 0], 0),
          choice("unset", ["a", "b"])
        ]
      })
    })
    assert.include(source, 'stale: Graph.combo(["a", "b"]),')
    assert.include(source, "number: Graph.combo([1, 2]),")
    assert.include(source, 'empty: Graph.combo(["a", ""], { default: "a" }),')
    assert.include(source, "zero: Graph.combo([1, 0], { default: 1 }),")
    assert.include(source, 'unset: Graph.combo(["a", "b"], { default: "a" })')
  })

  it("types a fixed list whose choices hold a slash by its choices, and a list of files in folders as files", () => {
    const { source } = NodeCodegen.generate({
      Pick: spec("Pick", {
        inputs: [
          // Fixed lists of ComfyUI 0.46.4 (SetUnionControlNetType, FluxKontextMultiReferenceLatentMethod, KlingTextToVideoNode).
          choice("type", ["auto", "hed/pidi/scribble/ted"]),
          choice("method", ["offset", "uxo/uno"]),
          choice("mode", ["pro mode / 5s duration / kling-v2-5-turbo"]),
          // A server's models, in folders as it lists them.
          choice("checkpoint", ["SD1.5/model.safetensors", "sdxl.safetensors"]),
          choice("windows", ["SD1.5\\model.ckpt"]),
          // Versions are no files, nor is a one-letter "extension"; a two-letter one is (`.pt`).
          choice("version", ["SD1.x", "SD2.x", "v1.5", "2.0"]),
          choice("weights", ["None", "embedding.pt"])
        ]
      })
    })
    assert.include(source, 'version: Graph.combo(["SD1.x", "SD2.x", "v1.5", "2.0"], { default: "SD1.x" }),')
    assert.include(source, "weights: Graph.file()")
    assert.include(source, 'type: Graph.combo(["auto", "hed/pidi/scribble/ted"], { default: "auto" }),')
    assert.include(source, 'method: Graph.combo(["offset", "uxo/uno"], { default: "offset" }),')
    assert.include(
      source,
      'mode: Graph.combo(["pro mode / 5s duration / kling-v2-5-turbo"], { default: "pro mode / 5s duration / kling-v2-5-turbo" }),'
    )
    assert.include(source, "checkpoint: Graph.file(),")
    assert.include(source, "windows: Graph.file(),\n")
  })

  it("writes TrainLoraNode the same whether or not its server has a LoRA, as a list of files", () => {
    const none = trainerListing(["[None]"])
    assert.include(declarationOf(none.source, "TrainLoraNode"), "existing_lora: Graph.file()")
    assert.strictEqual(
      none.hashes["TrainLoraNode"],
      trainerListing(["made-up.safetensors", "[None]"]).hashes["TrainLoraNode"]
    )
  })

  it("writes VAELoader the same whichever files its server has, as a list of files", () => {
    // ComfyUI lists `pixel_space` besides the VAEs it finds, and `taesd` when it finds its halves.
    const none = vaeLoaderListing(["pixel_space"])
    assert.include(declarationOf(none.source, "VAELoader"), "vae_name: Graph.file()")
    assert.strictEqual(none.hashes["VAELoader"], vaeLoaderListing(["taesd", "pixel_space"]).hashes["VAELoader"])
    assert.strictEqual(
      none.hashes["VAELoader"],
      vaeLoaderListing(["made-up.safetensors", "pixel_space"]).hashes["VAELoader"]
    )
    // Another class's list of such names is as fixed as it looks.
    assert.include(
      declarationOf(none.source, "SpaceMode"),
      'vae_name: Graph.combo(["pixel_space"], { default: "pixel_space" })'
    )
  })

  it("writes a DynamicCombo with each option's inputs, in optional when it can be left out", () => {
    // As ComfyUI 0.46.4 lists SaveImageAdvanced's format, with its options' inputs cut short.
    const { source } = NodeCodegen.generate({
      Save: NodeSpec.fromDefinition("Save", {
        name: "Save",
        input: {
          required: {
            format: [
              "COMFY_DYNAMICCOMBO_V3",
              {
                options: [
                  {
                    key: "png",
                    inputs: { required: { bit_depth: ["COMBO", { default: "8-bit", options: ["8-bit", "16-bit"] }] } }
                  },
                  {
                    key: "avif",
                    inputs: {
                      required: {
                        save_mode: [
                          "COMFY_DYNAMICCOMBO_V3",
                          {
                            options: [
                              { key: "still images", inputs: { required: {} } },
                              { key: "animated", inputs: { required: { fps: ["FLOAT", { default: 6.0, min: 0.01 }] } } }
                            ]
                          }
                        ]
                      }
                    }
                  }
                ]
              }
            ]
          },
          optional: { sign_mode: ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "solid" }, { key: "hollow" }] }] }
        },
        output: []
      })
    })
    assert.include(
      source,
      `    format: Graph.dynamicCombo({
      png: {
        bit_depth: Graph.combo(["8-bit", "16-bit"], { default: "8-bit" })
      },
      avif: {
        save_mode: Graph.dynamicCombo({
          "still images": {},
          animated: {
            fps: Graph.float({ default: 6, min: 0.01 })
          }
        })
      }
    }),`
    )
    assert.include(
      source,
      `    sign_mode: Graph.optional(Graph.dynamicCombo({
      solid: {},
      hollow: {}
    }))`
    )
  })

  it("writes an Autogrow with its template, names and minimum, and a DynamicGroup with its fields and rows", () => {
    // BatchImagesNode's images, ReferenceMultiLatent's images and LoadLoraModel's
    // loras, as ComfyUI 0.46.4 lists them (a tooltip added), and a list of
    // named widgets, which ComfyUI makes sockets.
    const { source } = NodeCodegen.generate({
      Grow: NodeSpec.fromDefinition("Grow", {
        name: "Grow",
        input: {
          required: {
            images: [
              "COMFY_AUTOGROW_V3",
              { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 2, max: 50 } }
            ],
            values: [
              "COMFY_AUTOGROW_V3",
              {
                template: {
                  input: { required: { value: ["FLOAT", { default: 0.0, forceInput: true }] } },
                  names: ["a", "b"],
                  min: 0
                }
              }
            ],
            loras: [
              "COMFY_DYNAMICGROUP_V3",
              {
                template: {
                  required: {
                    lora_name: ["COMBO", { options: [] }],
                    strength: ["FLOAT", { default: 1.0, min: -100.0, max: 100.0, tooltip: "How strongly" }]
                  }
                },
                min: 1,
                max: 20,
                group_name: "LoRA"
              }
            ]
          },
          optional: {
            references: [
              "COMFY_AUTOGROW_V3",
              {
                template: {
                  input: { required: {}, optional: { image: ["IMAGE", {}] } },
                  prefix: "image_",
                  min: 1,
                  max: 4
                }
              }
            ],
            // ComfyUI takes a group's rows by its minimum, optional or not.
            extra: ["COMFY_DYNAMICGROUP_V3", { template: { required: { x: ["INT", { default: 0 }] } } }],
            // One this module cannot read, without a minimum.
            odd: ["COMFY_AUTOGROW_V3", { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image" } }]
          }
        },
        output: []
      })
    })
    assert.include(
      source,
      'images: Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 50 }, min: 2 }),'
    )
    assert.include(source, 'values: Graph.autogrow(Graph.float(), { names: ["a", "b"], min: 0 }),')
    assert.include(
      source,
      `    loras: Graph.dynamicGroup({
      lora_name: Graph.file(),
      /** How strongly */
      strength: Graph.float({ default: 1, min: -100, max: 100 })
    }, { min: 1, max: 20 }),`
    )
    assert.include(
      source,
      'references: Graph.autogrow(Graph.optional(Graph.link("IMAGE")), { names: { prefix: "image_", max: 4 }, min: 1 }),'
    )
    assert.include(
      source,
      `    extra: Graph.dynamicGroup({
      x: Graph.int({ default: 0 })
    }, { min: 0, max: 20 }),`
    )
    assert.include(source, 'odd: Graph.dynamic("COMFY_AUTOGROW_V3")\n')
  })

  it("writes an input that is both required and optional once, as the required one", () => {
    // An object literal cannot have a key twice in TypeScript (TS1117), and
    // ComfyUI reads such an input as required (`get_input_info` looks there first).
    const { source } = NodeCodegen.generate({
      Twice: NodeSpec.fromDefinition("Twice", {
        name: "Twice",
        input: { required: { image: ["IMAGE"] }, optional: { image: ["MASK"] } },
        output: ["IMAGE"]
      })
    })
    assert.include(source, `  inputs: {\n    image: Graph.link("IMAGE")\n  },`)
  })

  it("gives each repeated output a name no other output has", () => {
    // The third output, a second IMAGE, would be IMAGE_2, which the second output is already called.
    assert.include(
      outputsOf(["IMAGE", "IMAGE_2", "IMAGE"]),
      `outputs: [
    ["IMAGE", "IMAGE"],
    ["IMAGE_2", "IMAGE"],
    ["IMAGE_2_2", "IMAGE"]
  ]`
    )
    // A later output keeps its own name, so the repeated one before it does without.
    assert.include(
      outputsOf(["IMAGE", "IMAGE", "IMAGE_1"]),
      `outputs: [
    ["IMAGE", "IMAGE"],
    ["IMAGE_1_1", "IMAGE"],
    ["IMAGE_1", "IMAGE"]
  ]`
    )
  })

  it("exports a class whose name cannot be one under another, and under its own name too", () => {
    const { source } = NodeCodegen.generate({
      "Image Save|pysssss": spec("Image Save|pysssss"),
      Image_Save_pysssss: spec("Image_Save_pysssss"),
      delete: spec("delete"),
      generatedFrom: spec("generatedFrom")
    })
    assert.include(source, 'export const Image_Save_pysssss = Graph.node("Image_Save_pysssss"')
    assert.include(source, 'export const Image_Save_pysssss1 = Graph.node("Image Save|pysssss"')
    assert.include(source, 'export const delete1 = Graph.node("delete"')
    assert.include(source, 'export const generatedFrom1 = Graph.node("generatedFrom"')
    assert.include(
      source,
      `export {
  Image_Save_pysssss1 as "Image Save|pysssss",
  delete1 as "delete"
}`
    )
  })

  it.effect("never gives a class a made-up name that another class really has", () =>
    Effect.gen(function* () {
      // `delete` is a keyword and `generatedFrom` names the module's metadata,
      // so each is declared under a made-up name, which must not be `delete1`
      // or `generatedFrom1`: other classes are called that, and a module that
      // exports a name twice does not load.
      const classTypes = ["delete", "delete1", "generatedFrom", "generatedFrom1", "a b", "a_b", "a_b1", "Graph"]
      const { source } = NodeCodegen.generate(
        Record.fromEntries(Array.map(classTypes, (classType) => [classType, spec(classType)])),
        { importFrom }
      )
      const exports = yield* load(source)
      for (const classType of Array.filter(classTypes, (name) => name !== "generatedFrom")) {
        assert.deepStrictEqual(exportedClass(exports, classType), Option.some(classType), classType)
      }
    })
  )

  it.effect("writes an option whose key comes twice once, as the first", () =>
    Effect.gen(function* () {
      const options = [
        { key: "png", inputs: { required: { level: ["INT", {}] } } },
        { key: "png", inputs: { required: { other: ["INT", {}] } } }
      ]
      const definition = yield* Effect.orDie(
        Schema.decodeEffect(NodeSpec.NodeDefinition)({
          name: "Save",
          output: [],
          input: { required: { format: ["COMFY_DYNAMICCOMBO_V3", { options }] } }
        })
      )
      const { source } = NodeCodegen.generate({ Save: NodeSpec.fromDefinition("Save", definition) })
      assert.strictEqual(String.split(source, "png: {").length, 2)
      assert.include(source, "level: Graph.int()")
    })
  )

  it("keeps a class named Graph under its own name, and imports Graph under another", () => {
    const { source } = NodeCodegen.generate({ Graph: spec("Graph") })
    assert.include(source, 'import { Graph as Graph1 } from "effect-comfy/graph"')
    assert.include(source, 'export const Graph = Graph1.node("Graph"')
    // The import's name is not part of the other classes' hashes.
    const { hashes } = NodeCodegen.generate({ Graph: spec("Graph"), Note: spec("Note") })
    assert.strictEqual(hashes["Note"], NodeCodegen.generate({ Note: spec("Note") }).hashes["Note"])
    assert.notInclude(source, "export {")
  })

  it("writes a description and a tooltip as doc comments, which no text can end early", () => {
    const quoted = 'Ends here */ and quotes hashes: { Fake: "00000000" }'
    const generated = NodeCodegen.generate({
      Doc: spec("Doc", {
        description: `${quoted}\nSecond line`,
        inputs: [
          {
            name: "steps",
            required: true,
            forceInput: false,
            tooltip: "How many steps\ud800",
            spec: NodeSpec.InputSpec.cases.Int.make({ default: 20, control: false })
          }
        ]
      })
    })
    assert.include(
      generated.source,
      `/**
 * Ends here *\\/ and quotes hashes: { Fake: "00000000" }
 * Second line
 */
export const Doc = Graph.node("Doc", {`
    )
    assert.include(
      generated.source,
      `    /** How many steps\ufffd */
    steps: Graph.int({ default: 20 })`
    )
    assert.deepStrictEqual(NodeCodegen.recordedHashes(generated.source), Option.some(generated.hashes))
  })

  it("writes an invisible character as an escape, and quotes a name that holds one or declares it without", () => {
    // Raw, each would not show in the file, and the repo's no-invisible-characters rule would report it.
    const generated = NodeCodegen.generate({
      "Join\u{200D}er": spec("Join\u{200D}er", {
        displayName: "Join\u{200B}er",
        description: "Reads right\u{202E}to left",
        inputs: [
          {
            name: "\u{3164}",
            required: true,
            forceInput: false,
            tooltip: "Tagged \u{1F3F4}\u{E0067}\u{E007F}",
            spec: NodeSpec.InputSpec.cases.Combo.make({ options: ["fast\u{FE0F}", "slow"], control: false })
          }
        ],
        outputs: [{ name: "OUT\u{200C}", type: "IMAGE", isList: false }]
      })
    })
    assert.notMatch(generated.source, /\p{Default_Ignorable_Code_Point}/u)
    // A doc comment reads no escapes, so it holds their text; a tag character is two UTF-16 units, as JSON writes it.
    assert.include(
      generated.source,
      `/** Reads right\\u202Eto left */
export const Join_er = Graph.node("Join\\u200Der", {
  title: "Join\\u200Ber",
  inputs: {
    /** Tagged \u{1F3F4}\\uDB40\\uDC67\\uDB40\\uDC7F */
    "\\u3164": Graph.combo(["fast\\uFE0F", "slow"], { default: "fast\\uFE0F" })
  },
  outputs: [["OUT\\u200C", "IMAGE"]]
})`
    )
    assert.include(generated.source, 'Join_er as "Join\\u200Der"')
    assert.deepStrictEqual(NodeCodegen.recordedHashes(generated.source), Option.some(generated.hashes))
  })

  it("ends a doc comment's line at a line separator, and writes another space as a plain one", () => {
    // Raw in a comment, lint's core no-irregular-whitespace would report each.
    const { source } = NodeCodegen.generate({
      Spaced: spec("Spaced", { description: "One\u{2028}Two\u{A0}words\u{3000}end" })
    })
    assert.include(source, "/**\n * One\n * Two words end\n */\nexport const Spaced")
  })

  it("writes an input and a class named __proto__ as keys, not as the prototype", () => {
    // An object literal would set the prototype; fromEntries makes an own key.
    const generated = NodeCodegen.generate(
      Record.fromEntries([
        [
          "__proto__",
          spec("__proto__", {
            inputs: [
              {
                name: "__proto__",
                required: true,
                forceInput: false,
                spec: NodeSpec.InputSpec.cases.Opaque.make({ type: "WEIRD" })
              }
            ]
          })
        ]
      ])
    )
    assert.include(generated.source, '["__proto__"]: Graph.opaque("WEIRD")')
    assert.deepStrictEqual(Record.keys(generated.hashes), ["__proto__"])
    assert.deepStrictEqual(NodeCodegen.recordedHashes(generated.source), Option.some(generated.hashes))
  })

  it("exports a class whose name has a lone surrogate under its made-up name only", () => {
    // `export { x as "\ud800" }` is a syntax error, so the whole module would fail to load.
    const { source } = NodeCodegen.generate({ "Load\ud800": spec("Load\ud800") })
    assert.include(source, "export const Load_ = ")
    assert.notInclude(source, "Load_ as")
  })

  it.effect("reads back the hashes it records, however the module is formatted", () =>
    Effect.gen(function* () {
      const generated = NodeCodegen.generate(
        { ...(yield* specs), "Image Save|pysssss": spec("Image Save|pysssss") },
        { comfyui: "0.46.0" }
      )
      assert.deepStrictEqual(NodeCodegen.recordedHashes(generated.source), Option.some(generated.hashes))
      // Every indented line joined to the one above, so the hashes are on one line.
      const joined = String.replaceAll(generated.source, /\n[ \t]+/g, " ")
      assert.include(joined, `export const generatedFrom = { comfyui: "0.46.0", hashes: { `)
      assert.deepStrictEqual(NodeCodegen.recordedHashes(joined), Option.some(generated.hashes))
      const crlf = String.replaceAll(generated.source, "\n", "\r\n")
      assert.deepStrictEqual(NodeCodegen.recordedHashes(crlf), Option.some(generated.hashes))
      assert.deepStrictEqual(NodeCodegen.recordedHashes("export const x = 1"), Option.none())
    })
  )

  it.effect("reads back hashes a formatter rewrote with single quotes and trailing commas", () =>
    Effect.gen(function* () {
      const generated = NodeCodegen.generate({
        ...(yield* specs),
        "Image Save|pysssss": spec("Image Save|pysssss"),
        'it\'s "quoted"': spec('it\'s "quoted"')
      })
      // What a formatter set to single quotes writes: a single quote inside a
      // key is escaped, a double quote is not.
      const singleQuoted = String.replaceAll(
        String.replaceAll(generated.source, /"((?:[^"\\]|\\.)*)"/g, "'$1'"),
        `'it's \\"quoted\\"'`,
        `'it\\'s "quoted"'`
      )
      assert.include(singleQuoted, `'it\\'s "quoted"': '`)
      assert.notMatch(singleQuoted, /"[0-9a-f]{8}"/)
      const trailing = String.replaceAll(singleQuoted, /('[0-9a-f]{8}')\n/g, "$1,\n")
      assert.deepStrictEqual(NodeCodegen.recordedHashes(singleQuoted), Option.some(generated.hashes))
      assert.deepStrictEqual(NodeCodegen.recordedHashes(trailing), Option.some(generated.hashes))
      // `\'` is valid JavaScript in either quote style, though JSON has no such escape.
      assert.deepStrictEqual(
        NodeCodegen.recordedHashes(declaring(`{ "a\\'b": "0123abcd", 'c\\'d': '89abcdef' }`)),
        Option.some({ "a'b": "0123abcd", "c'd": "89abcdef" })
      )
    })
  )

  it("gives up on a quoted key JSON cannot decode, rather than keeping it with its quotes", () => {
    // JavaScript escapes JSON does not have: hex, code point, NUL, vertical
    // tab, and a line continuation.
    for (const key of [`'Load\\x41'`, `"Load\\x41"`, `'\\u{1F600}'`, `'a\\0'`, `"a\\v"`, `'a\\\nb'`, `"a\\\nb"`]) {
      assert.deepStrictEqual(
        NodeCodegen.recordedHashes(declaring(`{ Fine: "00000001", ${key}: "0123abcd" }`)),
        Option.none(),
        key
      )
    }
  })

  it("reads only the generatedFrom declaration's hashes, not ones quoted by the server", () => {
    const decoy = 'hashes: { Fake: "00000000" }'
    const generated = NodeCodegen.generate({
      Pick: spec("Pick", {
        description: `Quotes\nexport const generatedFrom = { ${decoy} }`,
        inputs: [
          {
            name: "choice",
            required: true,
            forceInput: false,
            tooltip: decoy,
            spec: NodeSpec.InputSpec.cases.Combo.make({ options: [decoy, "b"], control: false })
          }
        ]
      }),
      generatedFrom: spec("generatedFrom")
    })
    assert.include(generated.source, `\n * export const generatedFrom = { ${decoy} }\n`)
    // What a formatter set to single quotes writes: a double quote in a string
    // needs no escape, so the choice holds a block that reads.
    const singleQuoted = String.replaceAll(
      String.replaceAll(generated.source, /"((?:[^"\\]|\\.)*)"/g, "'$1'"),
      '\\"',
      '"'
    )
    assert.include(singleQuoted, `Graph.combo(['${decoy}', 'b']`)
    assert.deepStrictEqual(NodeCodegen.recordedHashes(singleQuoted), Option.some(generated.hashes))
    // A real block edited by hand is not read, and nor is a quoted one in its place.
    const edited = String.replace(singleQuoted, "hashes: {\n", "hashes: {\n    // regenerated\n")
    assert.include(edited, "export const generatedFrom = {\n  hashes: {\n    // regenerated\n")
    assert.deepStrictEqual(NodeCodegen.recordedHashes(edited), Option.none())
    // Nor is a module that declares generatedFrom twice.
    assert.deepStrictEqual(NodeCodegen.recordedHashes(`${generated.source}\n${declaring("{}")}`), Option.none())
  })

  // Each entry could share the spaces before it with the one before, and the
  // pattern before this one tried every split, four times as many for each
  // entry 3 spaces apart. On 13 entries it ran for about a second once V8 had
  // compiled it, and five on its first run, which V8 interprets; either way
  // the thread is blocked, so no timeout could end it. The block reads now in
  // well under a millisecond, and the limit leaves room for a busy machine.
  it.live("gives up on a hashes block with no commas, closed or not, without backtracking", () =>
    Effect.gen(function* () {
      const entries = Array.join(
        Array.map(Array.range(1, 13), (n) => `Node${n}: "0123abcd"`),
        "   "
      )
      for (const source of [`export const generatedFrom = {\n  hashes: { ${entries}`, declaring(`{ ${entries} }`)]) {
        const [elapsed, hashes] = yield* Effect.timed(Effect.sync(() => NodeCodegen.recordedHashes(source)))
        assert.deepStrictEqual(hashes, Option.none())
        assert.isBelow(
          Duration.toMillis(elapsed),
          250,
          `recordedHashes took ${Duration.format(elapsed)} on 13 entries with no commas: it backtracks`
        )
      }
    })
  )

  it("reads a block of thousands of classes", () => {
    const entries = Array.map(Array.range(1, 5000), (n) => `Node${n}: "0123abcd"`)
    assert.deepStrictEqual(
      Option.map(NodeCodegen.recordedHashes(declaring(`{ ${Array.join(entries, ",\n")} }`)), (hashes) =>
        Record.size(hashes)
      ),
      Option.some(5000)
    )
  })

  it("names the file whose hashes it cannot read", () => {
    assert.strictEqual(
      new NodeCodegen.Unreadable({ file: "nodes.ts" }).message,
      "cannot find the hashes in nodes.ts; generate it again"
    )
  })

  it("tells which classes changed, were added and were removed", () => {
    const drift = NodeCodegen.drift(
      { A: "00000001", B: "00000002", C: "00000003" },
      { A: "00000001", B: "0000000f", D: "00000004" }
    )
    assert.deepStrictEqual(drift, { changed: ["B"], added: ["D"], removed: ["C"] })
    assert.isFalse(NodeCodegen.isUpToDate(drift))
    assert.isTrue(NodeCodegen.isUpToDate(NodeCodegen.drift({ A: "00000001" }, { A: "00000001" })))
    assert.strictEqual(
      new NodeCodegen.Outdated({ file: "nodes.ts", ...drift }).message,
      "nodes.ts is out of date (changed: B; new on the server: D; gone from the server: C); generate it again"
    )
  })

  it("keeps the classes of the modules named", () => {
    const all = {
      Core: spec("Core", { module: "nodes" }),
      Extra: spec("Extra", { module: "comfy_extras.nodes_upscale_model" }),
      Kj: spec("Kj", { module: "custom_nodes.comfyui-kjnodes" }),
      Other: spec("Other", { module: "custom_nodes.comfyui-kjnodes-fork" })
    }
    assert.deepStrictEqual(Record.keys(NodeCodegen.selectModules(all, ["comfy_extras", "comfyui-kjnodes"])), [
      "Extra",
      "Kj"
    ])
    assert.deepStrictEqual(Record.keys(NodeCodegen.selectModules(all, [])), ["Core", "Extra", "Kj", "Other"])
  })
})

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// The exit code and output the compiler prints for the module of `classes`, so
// `0` and nothing when it compiles, under the repo's settings, which are as
// strict as a user's can be (`exactOptionalPropertyTypes`, `noUnusedLocals`),
// with `Graph` from this package's source. Loading a module finds a name
// declared or exported twice; only the compiler finds a key written twice, or
// a default that is not one of its choices.
const typeCheck = Effect.fnUntraced(function* (classes: Readonly<Record<string, NodeSpec.NodeSpec>>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* Effect.orDie(path.fromFileUrl(new URL("../../../../", import.meta.url)))
  const graph = yield* Effect.orDie(path.fromFileUrl(new URL(importFrom)))
  const directory = yield* fs.makeTempDirectoryScoped()
  const config = yield* encodeJson({
    extends: path.join(root, "tsconfig.base.json"),
    // Checked, not built, from files inside the repo and outside it.
    compilerOptions: {
      composite: false,
      declaration: false,
      declarationMap: false,
      incremental: false,
      noEmit: true,
      rootDir: "/",
      allowImportingTsExtensions: true,
      rewriteRelativeImportExtensions: false,
      types: [],
      plugins: []
    },
    files: ["nodes.ts"]
  })
  yield* fs.writeFileString(path.join(directory, "package.json"), '{ "type": "module" }')
  yield* fs.writeFileString(path.join(directory, "tsconfig.json"), config)
  yield* fs.writeFileString(
    path.join(directory, "nodes.ts"),
    NodeCodegen.generate(classes, { importFrom: graph }).source
  )
  const handle = yield* spawner.spawn(
    ChildProcess.make(
      path.join(root, "node_modules", ".bin", "tsc"),
      ["--project", path.join(directory, "tsconfig.json"), "--pretty", "false"],
      { forceKillAfter: "5 seconds" }
    )
  )
  const output = yield* Stream.mkString(Stream.decodeText(handle.all))
  const exitCode = yield* handle.exitCode
  return { exitCode, output }
}, Effect.scoped)

// Classes made to collide, as object_info would list them: names that are a
// keyword, the metadata's or made up for another class, an input in both
// groups, a default that is not one of its choices, a repeated output, a
// DynamicCombo, and text that would end a comment or a string early.
const collisions = {
  await: { name: "await", input: {}, output: [] },
  default: { name: "default", input: {}, output: [] },
  delete: { name: "delete", input: {}, output: [] },
  delete1: { name: "delete1", input: {}, output: [] },
  generatedFrom: { name: "generatedFrom", input: {}, output: [] },
  generatedFrom1: { name: "generatedFrom1", input: {}, output: [] },
  Graph: { name: "Graph", input: {}, output: [] },
  "Image Save|pysssss": { name: "Image Save|pysssss", input: {}, output: [] },
  Image_Save_pysssss: { name: "Image_Save_pysssss", input: {}, output: [] },
  Pick: {
    name: "Pick",
    description: "Ends */ a comment",
    input: {
      required: {
        image: ["IMAGE"],
        method: [["a", "b"], { default: "c" }],
        seed: ["INT", { default: 0, min: 0, max: 2 ** 64 }],
        quoted: [['say "hi"', "back\\slash", "line\nbreak"]],
        format: [
          "COMFY_DYNAMICCOMBO_V3",
          { options: [{ key: "png", inputs: { required: { bits: [["8", "16"]] } } }, { key: "exr" }] }
        ],
        images: ["COMFY_AUTOGROW_V3", { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image" } }]
      },
      optional: { image: ["MASK"], ["__proto__"]: ["INT", { default: 1 }] }
    },
    output: ["IMAGE", "IMAGE", "IMAGE"],
    output_name: ["IMAGE", "IMAGE_2", "IMAGE"]
  }
}

layer(NodeServices.layer)("NodeCodegen's modules, compiled", (platform) => {
  platform.effect(
    "load and type-check for classes made to collide",
    () =>
      Effect.gen(function* () {
        const classes = NodeSpec.fromObjectInfo(yield* Schema.decodeEffect(NodeSpec.ObjectInfo)(collisions))
        const exports = yield* load(NodeCodegen.generate(classes, { importFrom }).source)
        for (const classType of Array.filter(Record.keys(classes), (name) => name !== "generatedFrom")) {
          assert.deepStrictEqual(exportedClass(exports, classType), Option.some(classType), classType)
        }
        assert.deepStrictEqual(yield* typeCheck(classes), { exitCode: ChildProcessSpawner.ExitCode(0), output: "" })
      }),
    { timeout: 60_000 }
  )
})

// The module `comfy codegen` writes for a clean ComfyUI, as a user gets it.
for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `NodeCodegen on ComfyUI ${version}`,
    (recorded) => {
      recorded.effect(
        "writes a module of every class, which loads and type-checks",
        () =>
          Effect.gen(function* () {
            const recording = yield* Recording.Recording
            const classes = NodeSpec.fromObjectInfo(
              yield* Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(yield* recording.objectInfo)
            )
            const exports = yield* load(NodeCodegen.generate(classes, { importFrom }).source)
            const unexported = Array.filter(
              Record.keys(classes),
              (classType) => !Option.contains(exportedClass(exports, classType), classType)
            )
            assert.deepStrictEqual(unexported, [])
            assert.deepStrictEqual(yield* typeCheck(classes), {
              exitCode: ChildProcessSpawner.ExitCode(0),
              output: ""
            })
          }),
        { timeout: 120_000 }
      )
    }
  )
}
