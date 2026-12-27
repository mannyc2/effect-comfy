import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Equal, Option, Record, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { ApiWorkflow, EditorWorkflow, NodeSpec, WorkflowProblem } from "../../src/workflow/index.ts"
import * as ApiGraph from "../../src/internal/apiGraph.ts"
import * as Samples from "../../src/testing/Samples.ts"
import * as Nodes from "../fixtures/nodes.ts"

const Problem = WorkflowProblem.WorkflowProblem

// The spec of a class as `/object_info` defines it, outputs and all.
const definedAs = (name: string, definition: Readonly<Record<string, unknown>>) =>
  Effect.map(Effect.orDie(Schema.decodeUnknownEffect(NodeSpec.NodeDefinition)({ name, ...definition })), (decoded) =>
    NodeSpec.fromDefinition(name, decoded)
  )

// The fixture's classes, and these as ComfyUI 0.46.4 lists them (without their
// tooltips): a DynamicCombo whose option holds another (SaveImageAdvanced), a
// DynamicGroup (LoadLoraModel), Autogrows named by a prefix (BatchImagesNode)
// and by a list (StringFormat), classes the editor gives inputs of their own
// (CustomCombo, SaveGLB, WebcamCapture), and widgets it never sends.
const specs = Effect.gen(function* () {
  const info = yield* Effect.orDie(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo))
  const more = yield* Effect.all({
    SaveImageAdvanced: definedAs("SaveImageAdvanced", {
      output: ["IMAGE"],
      output_name: ["images"],
      input: {
        required: {
          images: ["IMAGE", {}],
          filename_prefix: ["STRING", { default: "ComfyUI", multiline: false }],
          format: [
            "COMFY_DYNAMICCOMBO_V3",
            {
              options: [
                {
                  key: "png",
                  inputs: {
                    required: {
                      bit_depth: ["COMBO", { default: "8-bit", multiselect: false, options: ["8-bit", "16-bit"] }]
                    }
                  }
                },
                {
                  key: "avif",
                  inputs: {
                    required: {
                      crf: ["INT", { default: 18, min: 1, max: 63 }],
                      save_mode: [
                        "COMFY_DYNAMICCOMBO_V3",
                        {
                          options: [
                            { key: "still images", inputs: { required: {} } },
                            {
                              key: "animated",
                              inputs: {
                                required: {
                                  fps: ["FLOAT", { default: 6, min: 0.01, max: 1000, step: 0.01 }],
                                  loop_count: ["INT", { default: 0, min: 0, max: 1000 }]
                                }
                              }
                            }
                          ]
                        }
                      ]
                    }
                  }
                }
              ]
            }
          ]
        }
      }
    }),
    LoadLoraModel: definedAs("LoadLoraModel", {
      output: ["MODEL"],
      input: {
        required: {
          model: ["MODEL", {}],
          loras: [
            "COMFY_DYNAMICGROUP_V3",
            {
              template: {
                required: {
                  lora_name: ["COMBO", { multiselect: false, options: [] }],
                  strength: ["FLOAT", { default: 1, min: -100, max: 100, step: 0.01 }],
                  enabled: ["BOOLEAN", { default: true }]
                }
              },
              min: 1,
              max: 20
            }
          ]
        }
      }
    }),
    BatchImagesNode: definedAs("BatchImagesNode", {
      output: ["IMAGE"],
      input: {
        required: {
          images: [
            "COMFY_AUTOGROW_V3",
            { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 1, max: 50 } }
          ]
        }
      }
    }),
    StringFormat: definedAs("StringFormat", {
      output: ["STRING"],
      input: {
        required: {
          values: [
            "COMFY_AUTOGROW_V3",
            { template: { input: { required: { value: ["*", {}] } }, names: ["a", "b", "c", "d"], min: 0 } }
          ],
          f_string: ["STRING", { default: "{a}", multiline: true }]
        }
      }
    }),
    CustomCombo: definedAs("CustomCombo", {
      output: ["STRING", "INT"],
      output_name: ["STRING", "INDEX"],
      input: { required: { choice: ["COMBO", { multiselect: false, options: [] }] } }
    }),
    Mesh: definedAs("Mesh", { output: ["MESH"], input: { required: { file: ["STRING", {}] } } }),
    SaveGLB: definedAs("SaveGLB", {
      output: [],
      output_node: true,
      input: { required: { mesh: ["MESH,FILE_3D"], filename_prefix: ["STRING", { default: "3d/ComfyUI" }] } }
    }),
    WebcamCapture: definedAs("WebcamCapture", {
      output: ["IMAGE"],
      input: {
        required: {
          image: ["WEBCAM", {}],
          width: ["INT", { default: 0, min: 0, max: 16384 }],
          height: ["INT", { default: 0, min: 0, max: 16384 }]
        }
      }
    }),
    // A DynamicCombo whose option takes a link, between two links, as
    // SenseNovaConditioning's task does.
    Condition: definedAs("Condition", {
      output: ["CONDITIONING"],
      input: {
        required: {
          conditioning: ["CONDITIONING", {}],
          task: [
            "COMFY_DYNAMICCOMBO_V3",
            {
              options: [
                { key: "none", inputs: { required: {} } },
                {
                  key: "edit",
                  inputs: { required: { samples: ["LATENT", {}], strength: ["FLOAT", { default: 1, min: 0, max: 1 }] } }
                }
              ]
            }
          ],
          clip: ["CLIP", {}]
        }
      }
    }),
    // A combo with a "control after generate" choice, a list of choices, and
    // a widget the editor saves but never sends.
    CurveEditor: definedAs("CurveEditor", {
      output: ["CURVE"],
      input: { required: { curve: ["CURVE", { socketless: true }] }, optional: { histogram: ["HISTOGRAM", {}] } }
    }),
    BranchNode: definedAs("BranchNode", {
      output: ["COMFY_MATCHTYPE_V3"],
      input: {
        required: {
          branch: ["STRING", { widgetType: "COMFY_BRANCH_SELECTOR", multiline: false }],
          branch_names: ["ARRAY", { widgetType: "COMFY_BRANCH_INPUT_NAMES", socketless: true }]
        }
      }
    }),
    Pick: definedAs("Pick", {
      output: ["STRING"],
      input: {
        required: {
          style: [["a", "b", "c"], { control_after_generate: true }],
          tags: ["COMBO", { multiselect: true, options: ["red", "green", "blue"] }],
          player: ["AUDIO_UI", {}]
        }
      }
    })
  })
  return { ...NodeSpec.fromObjectInfo(info), ...more }
})

// The Graph classes for the ones above that `Graph.build` takes.
const SaveImageAdvanced = Graph.node("SaveImageAdvanced", {
  inputs: {
    images: Graph.link("IMAGE"),
    filename_prefix: Graph.string({ default: "ComfyUI" }),
    format: Graph.dynamicCombo({
      png: { bit_depth: Graph.combo(["8-bit", "16-bit"], { default: "8-bit" }) },
      avif: {
        crf: Graph.int({ default: 18, min: 1, max: 63 }),
        save_mode: Graph.dynamicCombo({
          "still images": {},
          animated: {
            fps: Graph.float({ default: 6, min: 0.01, max: 1000 }),
            loop_count: Graph.int({ default: 0, min: 0, max: 1000 })
          }
        })
      }
    })
  },
  outputs: [["images", "IMAGE"]]
})
const LoadLoras = Graph.node("LoadLoraModel", {
  inputs: {
    model: Graph.link("MODEL"),
    loras: Graph.dynamicGroup(
      {
        lora_name: Graph.file(),
        strength: Graph.float({ default: 1, min: -100, max: 100 }),
        enabled: Graph.boolean({ default: true })
      },
      { min: 1, max: 20 }
    )
  },
  outputs: [["MODEL", "MODEL"]]
})
const BatchImages = Graph.node("BatchImagesNode", {
  inputs: { images: Graph.autogrow(Graph.link("IMAGE"), { names: { prefix: "image", max: 50 }, min: 1 }) },
  outputs: [["IMAGE", "IMAGE"]]
})
const StringFormat = Graph.node("StringFormat", {
  inputs: {
    values: Graph.autogrow(Graph.link("*"), { names: ["a", "b", "c", "d"], min: 0 }),
    f_string: Graph.string({ default: "{a}" })
  },
  outputs: [["STRING", "STRING"]]
})

type Workflow = Readonly<Record<string, ApiWorkflow.ApiNode>>

// The samples are known to decode; a failure there is a broken test, not a result.
const decodeApi = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))
const txt2imgSample = Effect.orDie(decodeApi(Samples.txt2img))
const upscaleSample = Effect.orDie(decodeApi(Samples.upscale))

const fromApi = Effect.fnUntraced(function* (workflow: Workflow, options?: EditorWorkflow.FromApiOptions) {
  return yield* EditorWorkflow.fromApi(workflow, yield* specs, options)
})

// The workflow converted to the editor's format, read back as a saved file,
// and converted to the API format again.
const thereAndBack = Effect.fnUntraced(function* (workflow: Workflow, options?: EditorWorkflow.FromApiOptions) {
  const editor = yield* EditorWorkflow.decode(yield* fromApi(workflow, options))
  return yield* EditorWorkflow.toApi(editor, yield* specs)
})

const problemsOf = (workflow: Workflow) => Effect.map(Effect.flip(fromApi(workflow)), (error) => error.problems)

const nodeOf = (editor: EditorWorkflow.EditorWorkflow, id: number) =>
  Option.getOrThrow(Array.findFirst(editor.nodes, (node) => node.id === id))

// A workflow without the `_meta` keys besides `title`, which the editor keeps
// in a node's properties and `toApi` does not send.
const titlesOnly = (workflow: Workflow): Workflow =>
  Record.map(workflow, ({ _meta: meta, ...node }) => ({ ...node, _meta: { title: meta?.title } }))

const video = (inputs: Readonly<Record<string, unknown>>) => ({
  "1": { class_type: "Video", inputs, _meta: { title: "Video" } }
})

const loaded = { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Load Image" } }
const savedFrom = (id: string) => ({
  class_type: "SaveImage",
  inputs: { images: [id, 0], filename_prefix: "cat" },
  _meta: { title: "Save Image" }
})

describe("EditorWorkflow.fromApi", () => {
  // As the editor itself names them when it opens the same workflow.
  it.effect("can leave nodes the ids they have, with no colon in one", () =>
    Effect.gen(function* () {
      const workflow = {
        photo: loaded,
        "57:8": loaded,
        "57_8": loaded,
        "012": savedFrom("57:8"),
        "4": savedFrom("photo")
      }
      const editor = yield* fromApi(workflow, { nodeIds: "keep" })
      assert.deepStrictEqual(
        Array.map(editor.nodes, ({ id }) => id),
        [4, "photo", "57_8_", "57_8", "012"]
      )
      assert.strictEqual(editor.last_node_id, 4)
      assert.deepStrictEqual(editor.links, [
        [1, "photo", 0, 4, 0, "IMAGE"],
        [2, "57_8_", 0, "012", 0, "IMAGE"]
      ])
      assert.deepStrictEqual(yield* thereAndBack(workflow, { nodeIds: "keep" }), {
        photo: loaded,
        "57_8_": loaded,
        "57_8": loaded,
        "012": savedFrom("57_8_"),
        "4": savedFrom("photo")
      })
    })
  )

  it.effect("ends an Autogrow with an empty copy, after as many as its min when none is linked", () =>
    Effect.gen(function* () {
      const editor = yield* fromApi({
        "1": { class_type: "BatchImagesNode", inputs: {} },
        "2": { class_type: "StringFormat", inputs: { f_string: "x" } }
      })
      const namesOf = (id: number) => Array.map(nodeOf(editor, id).inputs ?? [], (input) => input.name)
      assert.deepStrictEqual(namesOf(1), ["images.image0", "images.image1"])
      assert.deepStrictEqual(namesOf(2), ["values.a", "f_string"])
    })
  )

  it.effect("writes every field the editor requires, a node at each depth in its own column", () =>
    Effect.gen(function* () {
      const editor = yield* fromApi({
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Load Image" } },
        "2": {
          class_type: "SaveImage",
          inputs: { images: ["1", 0], filename_prefix: "cat" },
          _meta: { title: "Save Image" }
        }
      })
      assert.deepStrictEqual(editor, {
        last_node_id: 2,
        last_link_id: 1,
        nodes: [
          {
            id: 1,
            type: "LoadImage",
            // Two rows of outputs, the image and its upload button.
            pos: [0, 0],
            size: [320, 2 * 20 + 2 * 24 + 8 + 6],
            flags: {},
            order: 0,
            mode: 0,
            inputs: [{ name: "image", type: "COMBO", widget: { name: "image" }, link: null }],
            outputs: [
              { name: "IMAGE", type: "IMAGE", links: [1] },
              { name: "MASK", type: "MASK", links: null }
            ],
            properties: { "Node name for S&R": "LoadImage" },
            widgets_values: ["cat.png", "image"]
          },
          {
            id: 2,
            type: "SaveImage",
            pos: [400, 0],
            size: [320, 20 + 24 + 8 + 6],
            flags: {},
            order: 1,
            mode: 0,
            inputs: [
              { name: "images", type: "IMAGE", link: 1 },
              { name: "filename_prefix", type: "STRING", widget: { name: "filename_prefix" }, link: null }
            ],
            outputs: [],
            properties: { "Node name for S&R": "SaveImage" },
            widgets_values: ["cat"]
          }
        ],
        links: [[1, 1, 0, 2, 0, "IMAGE"]],
        groups: [],
        config: {},
        extra: {},
        version: 0.4
      })
    })
  )

  it.effect("gives back the default text-to-image workflow, keeping its pack in the node's properties", () =>
    Effect.gen(function* () {
      const txt2img = yield* txt2imgSample
      assert.deepStrictEqual(yield* thereAndBack(txt2img), titlesOnly(txt2img))
      const editor = yield* fromApi(txt2img)
      assert.deepStrictEqual(nodeOf(editor, 9).properties, {
        "Node name for S&R": "SaveImage",
        cnr_id: "comfy-core"
      })
      // A title that is the class's display name is left to the editor.
      assert.deepStrictEqual(
        Array.map(editor.nodes, (node) => [node.id, node.title]),
        [
          [3, undefined],
          [4, undefined],
          [5, undefined],
          [6, "Positive"],
          [7, "Negative"],
          [8, undefined],
          [9, undefined]
        ]
      )
    })
  )

  it.effect("lays nodes out by the longest chain of links before them, in the workflow's order down a column", () =>
    Effect.gen(function* () {
      const txt2img = yield* txt2imgSample
      const editor = yield* fromApi(txt2img)
      const checkpoint = 3 * 20 + 24 + 8 + 6
      const prompt = 20 + 96 + 8 + 6
      assert.deepStrictEqual(
        Array.map(editor.nodes, (node) => [node.id, node.pos, node.order]),
        [
          [3, [800, 0], 4],
          [4, [0, 0], 0],
          [5, [0, checkpoint + 60], 1],
          [6, [400, 0], 2],
          [7, [400, prompt + 60], 3],
          [8, [1200, 0], 5],
          [9, [1600, 0], 6]
        ]
      )
      assert.deepStrictEqual(nodeOf(editor, 4).size, [320, checkpoint])
      assert.deepStrictEqual(nodeOf(editor, 6).size, [320, prompt])
      assert.isTrue(Equal.equals(yield* fromApi(txt2img), editor))
    })
  )

  it.effect("saves the seed it is given, and each control after it as `fixed` unless told otherwise", () =>
    Effect.gen(function* () {
      const txt2img = yield* txt2imgSample
      const sampler = nodeOf(yield* fromApi(txt2img), 3)
      assert.deepStrictEqual(sampler.widgets_values, [156680208700286, "fixed", 20, 8, "euler", "normal", 1])
      const randomized = nodeOf(yield* fromApi(txt2img, { controlMode: "randomize" }), 3)
      assert.deepStrictEqual(randomized.widgets_values, [156680208700286, "randomize", 20, 8, "euler", "normal", 1])
      // A combo's control is followed by its filter.
      const pick = { "1": { class_type: "Pick", inputs: { style: "b", tags: { __value__: ["red", "blue"] } } } }
      assert.deepStrictEqual(nodeOf(yield* fromApi(pick), 1).widgets_values, ["b", "fixed", "", ["red", "blue"]])
      // A list is held unwrapped, and sent wrapped again.
      assert.deepStrictEqual((yield* thereAndBack(pick))["1"]?.inputs, pick["1"].inputs)
    })
  )

  it.effect("saves a number given as text as that number, unless it is too large to be exact", () =>
    Effect.gen(function* () {
      const inputs = { width: "768", height: " 512 ", batch_size: "18446744073709551615" }
      const latent = nodeOf(yield* fromApi({ "1": { class_type: "EmptyLatentImage", inputs } }), 1)
      assert.deepStrictEqual(latent.widgets_values, [768, 512, "18446744073709551615"])
    })
  )

  it.effect("saves a value for the control that stays of the option a DynamicCombo starts with", () =>
    Effect.gen(function* () {
      const seed = ["INT", { default: 0, min: 0, max: 1000000, control_after_generate: true }]
      const classes = {
        Video: yield* definedAs("Video", {
          output: [],
          output_node: true,
          input: {
            required: {
              model: [
                "COMFY_DYNAMICCOMBO_V3",
                {
                  options: [
                    { key: "v4", inputs: { required: { seed } } },
                    { key: "v3", inputs: { required: {} } }
                  ]
                }
              ],
              watermark: ["BOOLEAN", { default: false }]
            }
          }
        })
      }
      const valuesOf = (workflow: Workflow) =>
        Effect.map(EditorWorkflow.fromApi(workflow, classes), (editor) => nodeOf(editor, 1).widgets_values)
      // Without the second `fixed`, the editor would read `true` as that
      // control's, and send `false` for the watermark.
      const both = video({ model: "v4", "model.seed": 10, watermark: true })
      assert.deepStrictEqual(yield* valuesOf(both), ["v4", 10, "fixed", "fixed", true])
      assert.deepStrictEqual(yield* EditorWorkflow.toApi(yield* EditorWorkflow.fromApi(both, classes), classes), both)
      assert.deepStrictEqual(yield* valuesOf(video({ model: "v3", watermark: true })), ["v3", "fixed", true])
      // It stands for no input, so one of that option is still not there.
      const { problems } = yield* Effect.flip(
        EditorWorkflow.fromApi(video({ model: "v3", "model.seed": 10, watermark: true }), classes)
      )
      assert.deepStrictEqual(problems, [
        Problem.cases.UnknownInput.make({ nodeId: "1", classType: "Video", input: "model.seed" })
      ])
    })
  )

  it.effect("holds a curve unwrapped, however the prompt gives it, since the editor wraps it when it queues", () =>
    Effect.gen(function* () {
      const curve = {
        points: [
          [0, 0],
          [0.5, 0.7],
          [1, 1]
        ],
        interpolation: "monotone_cubic"
      }
      // ComfyUI 0.48's editor queues the first, and the second from a subgraph's own curve.
      for (const given of [{ __type__: "CURVE", __value__: curve }, curve]) {
        const workflow = { "1": { class_type: "CurveEditor", inputs: { curve: given } } }
        assert.deepStrictEqual(nodeOf(yield* fromApi(workflow), 1).widgets_values, [curve])
        assert.deepStrictEqual((yield* thereAndBack(workflow))["1"]?.inputs, { curve })
      }
    })
  )

  it.effect("links an input whose class calls it socketless, but gives one that is only a widget no socket", () =>
    Effect.gen(function* () {
      const curve = {
        points: [
          [0, 0],
          [1, 1]
        ],
        interpolation: "linear"
      }
      const workflow = {
        "1": { class_type: "CurveEditor", inputs: { curve }, _meta: { title: "First" } },
        "2": { class_type: "CurveEditor", inputs: { curve: ["1", 0] }, _meta: { title: "Second" } },
        "3": {
          class_type: "BranchNode",
          inputs: { branch: "a", branch_names: { __value__: ["a", "b"] } },
          _meta: { title: "Third" }
        }
      }
      const editor = yield* fromApi(workflow)
      const socketsOf = (id: number) =>
        Array.map(nodeOf(editor, id).inputs ?? [], ({ link, name, type }) => [name, type, link ?? null])
      assert.deepStrictEqual(
        Array.map([1, 2, 3], (id) => socketsOf(id)),
        [
          [
            ["curve", "CURVE", null],
            ["histogram", "HISTOGRAM", null]
          ],
          [
            ["curve", "CURVE", 1],
            ["histogram", "HISTOGRAM", null]
          ],
          [["branch", "STRING", null]]
        ]
      )
      assert.deepStrictEqual(yield* thereAndBack(workflow), workflow)
    })
  )

  it.effect("keeps ids that are whole numbers, and numbers the others after the largest, links and all", () =>
    Effect.gen(function* () {
      const workflow = {
        "5": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Load Image" } },
        sampler: { class_type: "ImageScaleBy", inputs: { image: ["5", 0], upscale_method: "area", scale_by: 2 } },
        "07": { class_type: "ImageScaleBy", inputs: { image: ["sampler", 0], upscale_method: "area", scale_by: 3 } },
        "2": { class_type: "SaveImage", inputs: { images: ["07", 0], filename_prefix: "small" } }
      }
      const editor = yield* fromApi(workflow)
      // Ids that are whole numbers come first in an object, in order.
      assert.deepStrictEqual(
        Array.map(editor.nodes, (node) => [node.id, node.type]),
        [
          [2, "SaveImage"],
          [5, "LoadImage"],
          [6, "ImageScaleBy"],
          [7, "ImageScaleBy"]
        ]
      )
      assert.strictEqual(editor.last_node_id, 7)
      const back = yield* thereAndBack(workflow)
      assert.deepStrictEqual(Record.keys(back), ["2", "5", "6", "7"])
      assert.deepStrictEqual(back["6"]?.inputs, {
        image: ["5", 0],
        upscale_method: "area",
        scale_by: 2,
        sharpen: false
      })
      assert.deepStrictEqual(back["7"]?.inputs, {
        image: ["6", 0],
        upscale_method: "area",
        scale_by: 3,
        sharpen: false
      })
      assert.deepStrictEqual(back["2"]?.inputs, { images: ["7", 0], filename_prefix: "small" })
    })
  )

  it.effect("gives a widget the workflow leaves out its default, which the editor then sends", () =>
    Effect.gen(function* () {
      const upscale = yield* upscaleSample
      const back = yield* thereAndBack(upscale)
      assert.deepStrictEqual(
        back,
        Record.map(upscale, (node) =>
          node.class_type === "ImageScaleBy" ? { ...node, inputs: { ...node.inputs, sharpen: false } } : node
        )
      )
    })
  )

  it.effect("gives back what Graph.build makes, with semantic ids, links into widgets and every dynamic input", () =>
    Effect.gen(function* () {
      const workflow = Graph.build(
        (graph) => {
          const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "base.safetensors" })
          const loras = graph.add(LoadLoras, {
            model: checkpoint.MODEL,
            loras: [{ lora_name: "detail.safetensors" }, { lora_name: "style.safetensors", strength: 0.5 }]
          })
          const latent = graph.add(Nodes.EmptyLatentImage, { width: 768 })
          const positive = graph.add(Nodes.CLIPTextEncode, {
            text: "a {red|blue} cat // in a hat",
            clip: checkpoint.CLIP
          })
          const negative = graph.add(Nodes.CLIPTextEncode, { text: "blurry", clip: checkpoint.CLIP })
          const steps = graph.node("PrimitiveInt", { value: 30 }).output(0)
          const sampled = graph.add(Nodes.KSampler, {
            model: loras.MODEL,
            seed: 42,
            steps,
            positive: positive.CONDITIONING,
            negative: negative.CONDITIONING,
            latent_image: latent.LATENT
          })
          const image = graph.add(Nodes.VAEDecode, { samples: sampled.LATENT, vae: checkpoint.VAE }).IMAGE
          const batch = graph.add(BatchImages, { images: [image, undefined, image] })
          graph.add(StringFormat, { values: { c: image }, f_string: "{c}" })
          graph.add(SaveImageAdvanced, {
            images: batch.IMAGE,
            format: { avif: { crf: 30, save_mode: { animated: { fps: 12 } } } }
          })
        },
        { ids: "semantic" }
      )
      const primitive = yield* definedAs("PrimitiveInt", {
        output: ["INT"],
        input: { required: { value: ["INT", { default: 0, min: 0, max: 100 }] } }
      })
      const all = { ...(yield* specs), PrimitiveInt: primitive }
      const editor = yield* EditorWorkflow.decode(yield* EditorWorkflow.fromApi(workflow, all))
      const back = yield* EditorWorkflow.toApi(editor, all)
      const ids = Array.map(Record.keys(workflow), (_, index) => `${index + 1}`)
      assert.deepStrictEqual(Record.keys(back), ids)
      // Each node under its number, in the order `Graph.build` added them.
      const renamed = new Map(Array.zip(Record.keys(workflow), ids))
      const expected = Record.fromEntries(
        Array.map(Array.zip(ids, Record.values(workflow)), ([id, node]) => [
          id,
          {
            ...node,
            inputs: Record.map(node.inputs, (value) =>
              ApiGraph.isLink(value) ? [renamed.get(value[0]) ?? value[0], value[1]] : value
            )
          }
        ])
      )
      assert.deepStrictEqual(back, expected)

      const byType = (type: string) => Option.getOrThrow(Array.findFirst(editor.nodes, (node) => node.type === type))
      // The row count, then each row's fields.
      assert.deepStrictEqual(byType("LoadLoraModel").widgets_values, [
        2,
        "detail.safetensors",
        1,
        true,
        "style.safetensors",
        0.5,
        true
      ])
      // Each option's inputs after its combo, an option within it after that.
      assert.deepStrictEqual(byType("SaveImageAdvanced").widgets_values, ["ComfyUI", "avif", 30, "animated", 12, 0])
      assert.deepStrictEqual(
        Array.map(byType("SaveImageAdvanced").inputs ?? [], (input) => input.name),
        [
          "images",
          "filename_prefix",
          "format",
          "format.crf",
          "format.save_mode",
          "format.save_mode.fps",
          "format.save_mode.loop_count"
        ]
      )
      // The copies through the last linked, and one more for the next link.
      assert.deepStrictEqual(
        Array.map(byType("BatchImagesNode").inputs ?? [], (input) => [input.name, input["label"], input.link !== null]),
        [
          ["images.image0", "image0", true],
          ["images.image1", "image1", false],
          ["images.image2", "image2", true],
          ["images.image3", "image3", false]
        ]
      )
      assert.deepStrictEqual(
        Array.map(byType("StringFormat").inputs ?? [], (input) => input.name),
        ["values.a", "values.b", "values.c", "values.d", "f_string"]
      )
      // A dynamic prompt, escaped so that the editor sends it as it is.
      assert.deepStrictEqual(
        Array.map(
          Array.filter(editor.nodes, (node) => node.type === "CLIPTextEncode"),
          (node) => node.widgets_values
        ),
        [["a \\{red\\|blue\\} cat {/}{/} in a hat"], ["blurry"]]
      )
      // A link into a widget goes to its socket, which names the widget.
      assert.deepStrictEqual(
        Array.findFirst(byType("KSampler").inputs ?? [], (input) => input.name === "steps").pipe(
          Option.map((input) => [input.widget, input.type, input.link !== null])
        ),
        Option.some([{ name: "steps" }, "INT", true])
      )
    })
  )

  it.effect("puts the sockets an option adds after its combo's, where the editor inserts them", () =>
    Effect.gen(function* () {
      const editor = yield* fromApi({
        "1": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
        "2": {
          class_type: "Condition",
          inputs: { conditioning: ["3", 0], task: "edit", "task.samples": ["1", 0], "task.strength": 0.5 }
        },
        "3": { class_type: "Condition", inputs: { task: "none" } }
      })
      const condition = nodeOf(editor, 2)
      assert.deepStrictEqual(
        Array.map(condition.inputs ?? [], (input) => [input.name, input.widget !== undefined, input.link !== null]),
        [
          ["conditioning", false, true],
          ["task", true, false],
          ["task.samples", false, true],
          ["task.strength", true, false],
          ["clip", false, false]
        ]
      )
      assert.deepStrictEqual(condition.widgets_values, ["edit", 0.5])
      // Three rows of sockets without a widget, beside one output.
      assert.deepStrictEqual(condition.size, [320, 3 * 20 + 2 * 24 + 8 + 6])
    })
  )

  it.effect("saves what the editor works out or makes itself, and refuses any other value for it", () =>
    Effect.gen(function* () {
      const combo = {
        "1": {
          class_type: "CustomCombo",
          inputs: { choice: "9:16", index: 1, option1: "16:9", option2: "9:16", option3: "" }
        }
      }
      assert.deepStrictEqual(nodeOf(yield* fromApi(combo), 1).widgets_values, ["9:16", 1, "16:9", "9:16", ""])
      assert.deepStrictEqual((yield* thereAndBack(combo))["1"]?.inputs, combo["1"].inputs)
      const glb = {
        "1": { class_type: "Mesh", inputs: { file: "cat.glb" } },
        "2": { class_type: "SaveGLB", inputs: { mesh: ["1", 0], filename_prefix: "cat", image: "" } }
      }
      assert.deepStrictEqual((yield* thereAndBack(glb))["2"]?.inputs, glb["2"].inputs)
      assert.deepStrictEqual(
        yield* problemsOf({
          "1": { class_type: "CustomCombo", inputs: { choice: "9:16", index: 0, option1: "16:9", option2: "9:16" } },
          "2": { class_type: "Mesh", inputs: { file: "cat.glb" } },
          "3": { class_type: "SaveGLB", inputs: { mesh: ["2", 0], filename_prefix: "cat", image: "view.png" } },
          "4": { class_type: "Pick", inputs: { style: "a", player: "song.mp3" } }
        }),
        [
          Problem.cases.Unplaceable.make({
            nodeId: "1",
            classType: "CustomCombo",
            input: "index",
            reason: "the editor works this out from the node's other widgets when it queues, and sends another value"
          }),
          Problem.cases.Unplaceable.make({
            nodeId: "3",
            classType: "SaveGLB",
            input: "image",
            reason: "the editor sends a value of its own for this widget"
          }),
          Problem.cases.Unplaceable.make({
            nodeId: "4",
            classType: "Pick",
            input: "player",
            reason: "the editor saves this widget's value but never sends it"
          })
        ]
      )
    })
  )

  it.effect("refuses what the editor would not send as given: values made when it queues", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf({
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "base.safetensors" } },
        "2": { class_type: "CLIPTextEncode", inputs: { text: "a \\{literal\\} brace", clip: ["1", 1] } },
        "3": { class_type: "CLIPTextEncode", inputs: { text: "ends in \\", clip: ["1", 1] } },
        "4": { class_type: "WebcamCapture", inputs: { width: 640, height: 480 } },
        "5": { class_type: "SaveImage", inputs: { images: ["4", 0], filename_prefix: "%date:yyyy-MM-dd%/cat" } }
      })
      const rewrites =
        "the editor rewrites dynamic prompts when it queues, and cannot send a backslash before {, nor one at the end"
      assert.deepStrictEqual(problems, [
        Problem.cases.QueueTimeValue.make({
          nodeId: "2",
          classType: "CLIPTextEncode",
          input: "text",
          reason: rewrites
        }),
        Problem.cases.QueueTimeValue.make({
          nodeId: "3",
          classType: "CLIPTextEncode",
          input: "text",
          reason: rewrites
        }),
        Problem.cases.QueueTimeValue.make({
          nodeId: "4",
          classType: "WebcamCapture",
          input: "image",
          reason: "the editor takes a picture with the webcam for this when it queues; load one with LoadImage instead"
        }),
        Problem.cases.QueueTimeValue.make({
          nodeId: "5",
          classType: "SaveImage",
          input: "filename_prefix",
          reason: "the editor fills in %date:\u{2026}% patterns here when it queues; write the prefix it should send"
        })
      ])
      // Linked, the webcam's image is not the editor's to make.
      const linked = yield* thereAndBack({
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": { class_type: "WebcamCapture", inputs: { image: ["1", 0], width: 640, height: 480 } }
      })
      assert.deepStrictEqual(linked["2"]?.inputs, { image: ["1", 0], width: 640, height: 480 })
    })
  )

  it.effect("escapes a backslash before a } or | so that the editor sends both", () =>
    Effect.gen(function* () {
      const text = "a \\} b \\| c \\\\} d {e|f} g//h \\/ i"
      const given = {
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "base.safetensors" } },
        "2": { class_type: "CLIPTextEncode", inputs: { text, clip: ["1", 1] } }
      }
      const back = yield* thereAndBack(given)
      assert.strictEqual(back["2"]?.inputs["text"], text)
    })
  )

  it.effect("writes a default the editor would rewrite so that it sends it, and refuses one it cannot send", () =>
    Effect.gen(function* () {
      const classes = {
        Prompt: yield* definedAs("Prompt", {
          output: [],
          output_node: true,
          input: { optional: { text: ["STRING", { default: "a {b|c}", dynamicPrompts: true }] } }
        }),
        SaveVideo: yield* definedAs("SaveVideo", {
          output: [],
          output_node: true,
          input: { optional: { filename_prefix: ["STRING", { default: "%date:yyyy%/clip" }] } }
        })
      }
      const editor = yield* EditorWorkflow.fromApi({ "1": { class_type: "Prompt", inputs: {} } }, classes)
      const back = yield* EditorWorkflow.toApi(yield* EditorWorkflow.decode(editor), classes)
      assert.deepStrictEqual(back["1"]?.inputs, { text: "a {b|c}" })
      const refused = yield* Effect.flip(
        EditorWorkflow.fromApi({ "1": { class_type: "SaveVideo", inputs: {} } }, classes)
      )
      assert.deepStrictEqual(refused.problems, [
        Problem.cases.QueueTimeValue.make({
          nodeId: "1",
          classType: "SaveVideo",
          input: "filename_prefix",
          reason: "the editor fills in %date:\u{2026}% patterns here when it queues; write the prefix it should send"
        })
      ])
    })
  )

  it.effect("holds at least a group's `min` rows, and gives a socket every type its input takes", () =>
    Effect.gen(function* () {
      const row = { required: { strength: ["FLOAT", { default: 1 }] } }
      const classes = {
        Rows: yield* definedAs("Rows", {
          output: ["INT"],
          input: { required: { rows: ["COMFY_DYNAMICGROUP_V3", { template: row, min: 2, max: 5 }] } }
        }),
        Rate: yield* definedAs("Rate", {
          output: [],
          output_node: true,
          input: { required: { frame_rate: ["FLOAT,INT", { default: 25, widgetType: "FLOAT" }] } }
        })
      }
      const editor = yield* EditorWorkflow.fromApi(
        {
          "1": { class_type: "Rows", inputs: { "rows.0.strength": 0.5 } },
          "2": { class_type: "Rate", inputs: { frame_rate: ["1", 0] } }
        },
        classes
      )
      const [rows, rate] = editor.nodes
      assert.deepStrictEqual(rows?.widgets_values, [2, 0.5, 1])
      assert.deepStrictEqual(
        Array.map(rate?.inputs ?? [], ({ name, type }) => [name, type]),
        [["frame_rate", "FLOAT,INT"]]
      )
    })
  )

  it.effect("refuses a link to a DynamicCombo, which matches none of its options", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf({
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "2": { class_type: "SaveImageAdvanced", inputs: { images: ["1", 0], filename_prefix: "x", format: ["1", 0] } }
      })
      assert.deepStrictEqual(problems, [
        Problem.cases.Unplaceable.make({
          nodeId: "2",
          classType: "SaveImageAdvanced",
          input: "format",
          reason: "ComfyUI matches a link to none of its options, and the editor holds one of them"
        })
      ])
    })
  )

  it.effect("refuses inputs the editor cannot hold: values for sockets, links to no socket, inputs not there", () =>
    Effect.gen(function* () {
      const socket =
        "it is a socket in the editor, which takes a link, not a value; link it to a node that outputs the value, such as PrimitiveInt"
      assert.deepStrictEqual(
        yield* problemsOf({
          "1": { class_type: "LoadImage", inputs: { image: "cat.png", upload: ["6", 0] } },
          "2": { class_type: "ImageScaleBy", inputs: { image: 5, upscale_method: "area", scale_by: 2 } },
          "3": { class_type: "StringFormat", inputs: { "values.a": ["1", 0], "values.b": 81, "values.e": 1 } },
          "4": { class_type: "BatchImagesNode", inputs: { "images.image0": "cat.png" } },
          "5": { class_type: "LoadLoraModel", inputs: { model: ["1", 0], loras: ["1", 0] } },
          "6": { class_type: "KSampler", inputs: { seeds: 1 } }
        }),
        [
          Problem.cases.Unplaceable.make({
            nodeId: "1",
            classType: "LoadImage",
            input: "upload",
            reason: "its widget has no socket in the editor, so no link can reach it"
          }),
          Problem.cases.Unplaceable.make({ nodeId: "2", classType: "ImageScaleBy", input: "image", reason: socket }),
          Problem.cases.Unplaceable.make({ nodeId: "3", classType: "StringFormat", input: "values.b", reason: socket }),
          Problem.cases.UnknownInput.make({ nodeId: "3", classType: "StringFormat", input: "values.e" }),
          Problem.cases.Unplaceable.make({
            nodeId: "4",
            classType: "BatchImagesNode",
            input: "images.image0",
            reason: socket
          }),
          Problem.cases.Unplaceable.make({
            nodeId: "5",
            classType: "LoadLoraModel",
            input: "loras",
            reason: "its widget has no socket in the editor, so no link can reach it"
          }),
          Problem.cases.UnknownInput.make({ nodeId: "6", classType: "KSampler", input: "seeds" })
        ]
      )
    })
  )

  it.effect("can leave out what the editor has no place for, and hold a text as it is given", () =>
    Effect.gen(function* () {
      const text = "a \\{literal\\} brace"
      const prefix = "%date:yyyy-MM-dd%/cat"
      const editor = yield* fromApi(
        {
          "1": { class_type: "LoadImage", inputs: { image: "cat.png", upload: ["7", 0] } },
          "2": { class_type: "ImageScaleBy", inputs: { image: 5, upscale_method: ["1"], scale_by: 2 } },
          "3": { class_type: "SaveImage", inputs: { images: ["9", 0], filename_prefix: prefix, foo: 1 } },
          "4": { class_type: "SaveImage", inputs: { images: ["1", 2], filename_prefix: "cat" } },
          "5": { class_type: "CLIPTextEncode", inputs: { text } },
          "6": {
            class_type: "SaveImageAdvanced",
            inputs: { images: ["1", 0], filename_prefix: "x", format: ["7", 0] }
          },
          "7": { class_type: "LoadImage", inputs: { image: "dog.png" } }
        },
        { unplaceable: "drop" }
      )
      assert.deepStrictEqual(editor.links, [[1, 1, 0, 6, 0, "IMAGE"]])
      assert.deepStrictEqual(
        Array.flatMap(editor.nodes, ({ id, inputs = [] }) =>
          Array.flatMap(inputs, ({ link, name }) => (link === null ? [] : [[id, name, link]]))
        ),
        [[6, "images", 1]]
      )
      assert.deepStrictEqual(
        Array.map(editor.nodes, (node) => node.widgets_values),
        [
          ["cat.png", "image"],
          ["bilinear", 2, false],
          [prefix],
          ["cat"],
          [text],
          ["x", "png", "8-bit"],
          ["dog.png", "image"]
        ]
      )
    })
  )

  it.effect("refuses even then a class it has no spec of, one that the editor keeps for itself, and a loop", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        fromApi(
          {
            "1": { class_type: "NotInstalled", inputs: { foo: 1 } },
            "2": { class_type: "Reroute", inputs: { "": ["1", 0] } },
            "3": { class_type: "ImageScaleBy", inputs: { image: ["4", 0], upscale_method: 5, foo: 1 } },
            "4": { class_type: "ImageScaleBy", inputs: { image: ["3", 0] } }
          },
          { unplaceable: "drop" }
        )
      )
      assert.deepStrictEqual(refused.problems, [
        Problem.cases.UnknownNodeClass.make({ nodeId: "1", classType: "NotInstalled" }),
        Problem.cases.EditorOnlyClass.make({ nodeId: "2", classType: "Reroute" }),
        Problem.cases.Loop.make({ nodes: ["3", "4"] })
      ])
    })
  )

  it.effect("refuses classes it lacks or the editor keeps for itself, broken links and loops, all at once", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* problemsOf({
          "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
          "2": { class_type: "NotInstalled", inputs: {} },
          "3": { class_type: "Reroute", inputs: { "": ["1", 0] } },
          "4": { class_type: "SaveImage", inputs: { images: ["1"], filename_prefix: "a" } },
          "5": { class_type: "SaveImage", inputs: { images: ["9", 0], filename_prefix: "b" } },
          "6": { class_type: "SaveImage", inputs: { images: ["1", 2], filename_prefix: "c" } },
          "7": { class_type: "ImageScaleBy", inputs: { image: ["8", 0], upscale_method: "area", scale_by: 2 } },
          "8": { class_type: "ImageScaleBy", inputs: { image: ["7", 0], upscale_method: "area", scale_by: 2 } }
        }),
        [
          Problem.cases.UnknownNodeClass.make({ nodeId: "2", classType: "NotInstalled" }),
          Problem.cases.EditorOnlyClass.make({ nodeId: "3", classType: "Reroute" }),
          Problem.cases.MalformedLink.make({ nodeId: "4", classType: "SaveImage", input: "images" }),
          Problem.cases.MissingSource.make({ nodeId: "5", classType: "SaveImage", input: "images", source: "9" }),
          Problem.cases.MissingOutput.make({
            nodeId: "6",
            classType: "SaveImage",
            input: "images",
            source: "1",
            sourceClass: "LoadImage",
            slot: 2,
            outputs: 2
          }),
          Problem.cases.Loop.make({ nodes: ["7", "8"] })
        ]
      )
    })
  )
})
