import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, Schema } from "effect"
import { ApiWorkflow, EditorWorkflow, NodeSpec, Template } from "../../src/workflow/index.ts"
import {
  nestedApi,
  nestedEditor,
  objectInfo,
  subgraphApi,
  subgraphEditor,
  txt2img,
  txt2imgEditor
} from "../../src/testing/Samples.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const specs = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(objectInfo).pipe(
  Effect.map((info) => NodeSpec.fromObjectInfo(info)),
  Effect.orDie
)

const decodeApi = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

// The spec of a class with these inputs, as `/object_info` declares them.
const classOf = (name: string, input: unknown, output: ReadonlyArray<string> = []) =>
  Effect.map(Effect.orDie(Schema.decodeUnknownEffect(NodeSpec.NodeDefinition)({ name, output, input })), (definition) =>
    NodeSpec.fromDefinition(name, definition)
  )

const convert = Effect.fnUntraced(function* (workflow: unknown) {
  const editor = yield* EditorWorkflow.decode(workflow)
  return yield* EditorWorkflow.toApi(editor, yield* specs)
})

const problemsOf = (workflow: unknown) => Effect.map(Effect.flip(convert(workflow)), (error) => error.problems)

// One image loaded, passed through `between`, and saved.
const loadThenSave = (between: ReadonlyArray<unknown>, links: ReadonlyArray<unknown>) => ({
  nodes: [
    { id: 1, type: "LoadImage", widgets_values: ["cat.png", "image"] },
    ...between,
    { id: 9, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 9 }], widgets_values: ["out"] }
  ],
  links
})

const saved = (images: unknown) => ({
  class_type: "SaveImage",
  inputs: { images, filename_prefix: "out" },
  _meta: { title: "Save Image" }
})

const loaded = { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Load Image" } }

const scaled = (image: unknown, scaleBy: number) => ({
  class_type: "ImageScaleBy",
  inputs: { image, upscale_method: "area", scale_by: scaleBy, sharpen: false },
  _meta: { title: "Upscale Image By" }
})

type Step = { readonly id: number } & Readonly<Record<string, unknown>>

// A step that passes an image on: an ImageScaleBy by `scale`, or a subgraph
// instance when `type` names one.
const step = (node: Step, link: number) => ({
  type: "ImageScaleBy",
  widgets_values: ["area", node["scale"] ?? 2, false],
  ...node,
  inputs: [{ name: "image", type: "IMAGE", link }],
  outputs: [{ name: "IMAGE", type: "IMAGE" }]
})

// An image loaded by node 1, passed through `steps` in turn and saved by
// node 9, with `rest` added to the workflow.
const pipeline = (steps: ReadonlyArray<Step>, rest: Readonly<Record<string, unknown>>) => {
  const ids = Array.map(steps, (node) => node.id)
  return {
    nodes: [
      { id: 1, type: "LoadImage", widgets_values: ["cat.png", "image"] },
      ...Array.map(steps, (node, index) => step(node, index + 1)),
      { id: 9, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: steps.length + 1 }] }
    ],
    links: Array.map(Array.zip([1, ...ids], [...ids, 9]), ([origin, target], index) => [
      index + 1,
      origin,
      0,
      target,
      0,
      "IMAGE"
    ]),
    ...rest
  }
}

// A subgraph definition that passes its image through `steps` in turn.
const subgraph = (id: string, steps: ReadonlyArray<Step>) => {
  const ids = Array.map(steps, (node) => node.id)
  return {
    id,
    inputs: [{ name: "image", type: "IMAGE" }],
    outputs: [{ name: "IMAGE", type: "IMAGE" }],
    nodes: Array.map(steps, (node, index) => step(node, index + 1)),
    links: Array.map(Array.zip([-10, ...ids], [...ids, -20]), ([origin, target], index) => ({
      id: index + 1,
      origin_id: origin,
      origin_slot: 0,
      target_id: target,
      target_slot: 0,
      type: "IMAGE"
    }))
  }
}

const savedAs = (images: unknown) => ({
  class_type: "SaveImage",
  inputs: { images, filename_prefix: "ComfyUI" },
  _meta: { title: "Save Image" }
})

const withoutMeta = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>) =>
  Record.map(workflow, ({ class_type, inputs }) => ({ class_type, inputs }))

describe("EditorWorkflow.toApi", () => {
  it.effect("converts the default workflow as Export (API) does", () =>
    Effect.gen(function* () {
      const api = yield* convert(txt2imgEditor)
      const expected = yield* Effect.orDie(decodeApi(txt2img))
      assert.deepStrictEqual(withoutMeta(api), withoutMeta(expected))
      assert.deepStrictEqual(api["6"], {
        class_type: "CLIPTextEncode",
        inputs: { text: "a cat in a hat", clip: ["4", 1] },
        _meta: { title: "Positive" }
      })
    })
  )

  it.effect("expands a subgraph, taking the promoted widget value saved on its instance", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* convert(subgraphEditor), subgraphApi)
    })
  )

  it.effect("matches subgraph inputs to an instance that lists only its linked ones by name", () =>
    Effect.gen(function* () {
      // The subgraph's widget input comes first, and the instance leaves it
      // out of its inputs, as the editor saves a widget that is not a socket:
      // by position, `scale` would read the image's link.
      const api = yield* convert({
        nodes: [
          { id: 1, type: "LoadImage", widgets_values: ["cat.png", "image"] },
          { id: 2, type: "scale", inputs: [{ name: "image", type: "IMAGE", link: 1 }], widgets_values: [3] },
          { id: 3, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 2 }], widgets_values: ["big"] }
        ],
        links: [
          [1, 1, 0, 2, 0, "IMAGE"],
          [2, 2, 0, 3, 0, "IMAGE"]
        ],
        definitions: {
          subgraphs: [
            {
              id: "scale",
              inputs: [
                { name: "scale", type: "FLOAT" },
                { name: "image", type: "IMAGE" }
              ],
              outputs: [{ name: "IMAGE", type: "IMAGE" }],
              nodes: [
                {
                  id: 4,
                  type: "ImageScaleBy",
                  inputs: [
                    { name: "image", type: "IMAGE", link: 1 },
                    { name: "scale_by", type: "FLOAT", widget: { name: "scale_by" }, link: 2 }
                  ],
                  widgets_values: ["area", 2, false]
                }
              ],
              links: [
                { id: 1, origin_id: -10, origin_slot: 1, target_id: 4, target_slot: 0, type: "IMAGE" },
                { id: 2, origin_id: -10, origin_slot: 0, target_id: 4, target_slot: 1, type: "FLOAT" },
                { id: 3, origin_id: 4, origin_slot: 0, target_id: -20, target_slot: 0, type: "IMAGE" }
              ]
            }
          ]
        }
      })
      assert.deepStrictEqual(api["2:4"]?.inputs, {
        image: ["1", 0],
        upscale_method: "area",
        scale_by: 3,
        sharpen: false
      })
    })
  )

  it.effect("expands subgraphs inside subgraphs, joining instance ids", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* convert(nestedEditor), nestedApi)
      const editor = yield* EditorWorkflow.decode(nestedEditor)
      assert.deepStrictEqual(EditorWorkflow.classTypes(editor), ["LoadImage", "SaveImage", "ImageScaleBy"])
    })
  )

  it.effect("renumbers an inner node whose id is taken, after last_node_id, as the editor does on opening", () =>
    Effect.gen(function* () {
      // Templates in ComfyUI's gallery do this: "a" reuses the id of the
      // root's node 2, and "b" the id "a" kept.
      const api = yield* convert(
        pipeline(
          [
            { id: 2, type: "a" },
            { id: 3, type: "b" }
          ],
          {
            version: 0.4,
            last_node_id: 9,
            definitions: {
              subgraphs: [
                subgraph("a", [
                  { id: 7, scale: 2 },
                  { id: 2, scale: 3 }
                ]),
                subgraph("b", [{ id: 7, scale: 4 }])
              ]
            }
          }
        )
      )
      assert.deepStrictEqual(api, {
        "1": loaded,
        "2:7": scaled(["1", 0], 2),
        "2:10": scaled(["2:7", 0], 3),
        "3:11": scaled(["2:10", 0], 4),
        "9": savedAs(["3:11", 0])
      })
    })
  )

  it.effect(
    "counts from a version 1 file's state.lastNodeId, and keeps the first of nodes or definitions that share an id",
    () =>
      Effect.gen(function* () {
        const api = yield* convert(
          pipeline([{ id: 2, type: "a" }], {
            version: 1,
            state: { lastNodeId: 20 },
            definitions: {
              subgraphs: [
                subgraph("a", [
                  { id: 2, scale: 3 },
                  { id: 2, scale: 5 }
                ]),
                subgraph("a", [{ id: 8, scale: 6 }])
              ]
            }
          })
        )
        assert.deepStrictEqual(api, { "1": loaded, "2:21": scaled(["1", 0], 3), "9": savedAs(["2:21", 0]) })
      })
  )

  it.effect("queues the inside of a bypassed instance nested in a subgraph, but not of one in the root graph", () =>
    Effect.gen(function* () {
      // As ComfyUI's editor does: its consumers read past it either way.
      const api = yield* convert(
        pipeline(
          [
            { id: 2, type: "outer" },
            { id: 4, type: "inner", mode: 4 }
          ],
          {
            definitions: {
              subgraphs: [
                subgraph("outer", [{ id: 5, type: "inner", mode: 4 }]),
                subgraph("inner", [{ id: 6, scale: 3 }])
              ]
            }
          }
        )
      )
      assert.deepStrictEqual(api, { "1": loaded, "2:5:6": scaled(["1", 0], 3), "9": savedAs(["1", 0]) })
    })
  )

  it.effect("sends what the editor's own widgets send: the value saved by name, or the widget's own", () =>
    Effect.gen(function* () {
      // Types the editor draws its own widgets for, as ComfyUI declares them
      // (ImageCropV2's crop_region, ImageCompare's compare_view, CameraAngle's
      // view), none of which a spec can tell from a link.
      const definition = yield* Effect.orDie(
        Schema.decodeEffect(NodeSpec.NodeDefinition)({
          name: "Crop",
          output_node: true,
          output: [],
          input: {
            required: {
              crop_region: ["BOUNDING_BOX", { default: { x: 0, y: 0, width: 512, height: 512 }, socketless: true }],
              compare_view: ["IMAGECOMPARE", { socketless: true }],
              size: ["INT", { default: 64 }]
            },
            optional: { view: ["STRING", { widgetType: "CAMERA_ANGLE_VIEW", default: "", socketless: true }] }
          }
        })
      )
      const region = { x: 8, y: 16, width: 100, height: 200 }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          {
            id: 1,
            type: "Crop",
            widgets_values: [region, { before: "", after: "" }, 32, "front"],
            widgets_values_named: {
              crop_region: region,
              compare_view: { before: "", after: "" },
              size: 32,
              view: "front"
            }
          }
        ],
        links: []
      })
      const api = yield* EditorWorkflow.toApi(editor, { Crop: NodeSpec.fromDefinition("Crop", definition) })
      assert.deepStrictEqual(api["1"]?.inputs, { crop_region: region, compare_view: { __value__: ["", ""] }, size: 32 })
    })
  )

  it.effect("refuses a subgraph that contains itself, which the editor cannot queue", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf(
        pipeline([{ id: 2, type: "loop" }], {
          definitions: { subgraphs: [subgraph("loop", [{ id: 3, type: "loop" }])] }
        })
      )
      assert.deepStrictEqual(problems, [
        EditorWorkflow.Problem.cases.Malformed.make({ message: "subgraph loop contains itself (node 2:3)" })
      ])
    })
  )

  it.effect("follows reroutes", () =>
    Effect.gen(function* () {
      const api = yield* convert(
        loadThenSave(
          [
            { id: 2, type: "Reroute", inputs: [{ name: "", type: "*", link: 1 }] },
            { id: 3, type: "Reroute", inputs: [{ name: "", type: "*", link: 2 }] }
          ],
          [
            [1, 1, 0, 2, 0, "IMAGE"],
            [2, 2, 0, 3, 0, "*"],
            [9, 3, 0, 9, 0, "IMAGE"]
          ]
        )
      )
      assert.deepStrictEqual(api, { "1": loaded, "9": saved(["1", 0]) })
    })
  )

  it.effect("follows a chain of reroutes of any length, and reports reroutes that loop", () =>
    Effect.gen(function* () {
      // Reroutes 10..309, each fed by the one before; link n feeds node n.
      const chain = Array.makeBy(300, (i) => ({
        id: 10 + i,
        type: "Reroute",
        inputs: [{ name: "", type: "*", link: 10 + i }]
      }))
      const chainLinks = Array.makeBy(300, (i) => [10 + i, i === 0 ? 1 : 9 + i, 0, 10 + i, 0, "*"])
      const long = yield* convert(loadThenSave(chain, [...chainLinks, [9, 309, 0, 9, 0, "IMAGE"]]))
      assert.deepStrictEqual(long, { "1": loaded, "9": saved(["1", 0]) })

      const problems = yield* problemsOf(
        loadThenSave(
          [
            { id: 2, type: "Reroute", inputs: [{ name: "", type: "*", link: 3 }] },
            { id: 3, type: "Reroute", inputs: [{ name: "", type: "*", link: 2 }] }
          ],
          [
            [2, 2, 0, 3, 0, "*"],
            [3, 3, 0, 2, 0, "*"],
            [9, 3, 0, 9, 0, "IMAGE"]
          ]
        )
      )
      assert.deepStrictEqual(problems, [
        { _tag: "Unresolved", node: "9", input: "images", reason: "its links form a loop" }
      ])
    })
  )

  it.effect("puts a PrimitiveNode's value into the widget it feeds", () =>
    Effect.gen(function* () {
      const api = yield* convert({
        nodes: [
          { id: 1, type: "PrimitiveNode", widgets_values: [768, "fixed"] },
          {
            id: 2,
            type: "EmptyLatentImage",
            inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: 1 }],
            widgets_values: [512, 512, 1]
          }
        ],
        links: [[1, 1, 0, 2, 0, "INT"]]
      })
      assert.deepStrictEqual(api["2"]?.inputs, { width: 768, height: 512, batch_size: 1 })
      assert.deepStrictEqual(Record.keys(api), ["2"])
    })
  )

  it.effect("leaves muted nodes out and passes bypassed ones through", () =>
    Effect.gen(function* () {
      const api = yield* convert(
        loadThenSave(
          [
            {
              id: 2,
              type: "ImageScaleBy",
              mode: 4,
              inputs: [{ name: "image", type: "IMAGE", link: 1 }],
              outputs: [{ name: "IMAGE", type: "IMAGE", links: [9] }],
              widgets_values: ["area", 2, false]
            },
            { id: 3, type: "SaveImage", mode: 2, inputs: [{ name: "images", type: "IMAGE", link: 2 }] }
          ],
          [
            [1, 1, 0, 2, 0, "IMAGE"],
            [2, 1, 0, 3, 0, "IMAGE"],
            [9, 2, 0, 9, 0, "IMAGE"]
          ]
        )
      )
      assert.deepStrictEqual(api, { "1": loaded, "9": saved(["1", 0]) })
    })
  )

  it.effect("leaves out an input fed only by a muted node", () =>
    Effect.gen(function* () {
      const api = yield* convert({
        ...loadThenSave([], [[9, 1, 0, 9, 0, "IMAGE"]]),
        nodes: [
          { id: 1, type: "LoadImage", mode: 2, widgets_values: ["cat.png", "image"] },
          { id: 9, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 9 }], widgets_values: ["out"] }
        ]
      })
      assert.deepStrictEqual(api, { "9": { ...saved(undefined), inputs: { filename_prefix: "out" } } })
    })
  )

  it.effect("reads a GetNode through the SetNode of the same name", () =>
    Effect.gen(function* () {
      const api = yield* convert(
        loadThenSave(
          [
            { id: 2, type: "SetNode", inputs: [{ name: "IMAGE", type: "IMAGE", link: 1 }], widgets_values: ["photo"] },
            { id: 3, type: "GetNode", widgets_values: ["photo"] }
          ],
          [
            [1, 1, 0, 2, 0, "IMAGE"],
            [9, 3, 0, 9, 0, "IMAGE"]
          ]
        )
      )
      assert.deepStrictEqual(api, { "1": loaded, "9": saved(["1", 0]) })
    })
  )

  it.effect("reads widget values saved by name", () =>
    Effect.gen(function* () {
      const api = yield* convert({
        nodes: [
          {
            id: 1,
            type: "EmptyLatentImage",
            widgets_values: [1, 2, 3, 4],
            widgets_values_named: { width: 640, height: 480, batch_size: 2, extra: true }
          }
        ]
      })
      assert.deepStrictEqual(api["1"]?.inputs, { width: 640, height: 480, batch_size: 2 })
    })
  )

  it.effect("reads an object of values by name, a widget called length too, and as a list only when it is one", () =>
    Effect.gen(function* () {
      // EmptyHunyuanLatentVideo, as ComfyUI 0.46.4 declares it.
      const definition = yield* Effect.orDie(
        Schema.decodeEffect(NodeSpec.NodeDefinition)({
          name: "EmptyHunyuanLatentVideo",
          output: ["LATENT"],
          input: {
            required: {
              width: ["INT", { default: 848, min: 16, max: 16384, step: 16 }],
              height: ["INT", { default: 480, min: 16, max: 16384, step: 16 }],
              length: ["INT", { default: 25, min: 1, max: 16384, step: 4 }],
              batch_size: ["INT", { default: 1, min: 1, max: 4096 }]
            }
          }
        })
      )
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          // By name, as VideoHelperSuite's nodes save theirs.
          { id: 1, type: "EmptyHunyuanLatentVideo", widgets_values: { width: 640, length: 81 } },
          // A list kept as an object: each index, and their count.
          { id: 2, type: "EmptyHunyuanLatentVideo", widgets_values: { 0: 640, 1: 360, 2: 33, 3: 2, length: 4 } },
          // A count the object does not hold the values for is not a list's.
          { id: 3, type: "EmptyLatentImage", widgets_values: { 0: 640, width: 768, length: 2 ** 40 } }
        ]
      })
      const api = yield* EditorWorkflow.toApi(editor, {
        ...(yield* specs),
        EmptyHunyuanLatentVideo: NodeSpec.fromDefinition("EmptyHunyuanLatentVideo", definition)
      })
      assert.deepStrictEqual(api["1"]?.inputs, { width: 640, height: 480, length: 81, batch_size: 1 })
      assert.deepStrictEqual(api["2"]?.inputs, { width: 640, height: 360, length: 33, batch_size: 2 })
      assert.deepStrictEqual(api["3"]?.inputs, { width: 768, height: 512, batch_size: 1 })
    })
  )

  it.effect("reads widget values by position when they fit, as the editor does, whatever the names say", () =>
    Effect.gen(function* () {
      const api = yield* convert({
        nodes: [
          {
            id: 1,
            type: "EmptyLatentImage",
            widgets_values: [640, 480, 2],
            widgets_values_named: { width: 1, height: 1, batch_size: 1 }
          }
        ]
      })
      assert.deepStrictEqual(api["1"]?.inputs, { width: 640, height: 480, batch_size: 2 })
    })
  )

  it.effect("sends linked inputs a dynamic input expanded into", () =>
    Effect.gen(function* () {
      const api = yield* convert({
        nodes: [
          { id: 1, type: "LoadImage", widgets_values: ["cat.png", "image"] },
          { id: 2, type: "ExampleDynamic", inputs: [{ name: "values.value0", type: "*", link: 1 }] }
        ],
        links: [[1, 1, 0, 2, 0, "IMAGE"]]
      })
      assert.deepStrictEqual(api["2"]?.inputs, { "values.value0": ["1", 0] })
    })
  )

  it.effect("starts a widget the save has no value for at its default, as the editor does", () =>
    Effect.gen(function* () {
      const api = yield* convert({
        nodes: [
          { id: 1, type: "EmptyLatentImage", widgets_values: [640, 480] },
          { id: 2, type: "EmptyLatentImage", widgets_values: [640, 480, 2, null, null] }
        ]
      })
      assert.deepStrictEqual(api["1"]?.inputs, { width: 640, height: 480, batch_size: 1 })
      assert.deepStrictEqual(api["2"]?.inputs, { width: 640, height: 480, batch_size: 2 })
    })
  )

  it.effect("counts an upload button only where the editor adds one", () =>
    Effect.gen(function* () {
      const classes = {
        // An image list that can be left out: the editor looks at required inputs only.
        MaybeImage: yield* classOf("MaybeImage", {
          required: { strength: ["FLOAT", { default: 1 }] },
          optional: { image: [["a.png", "cat.png"], { image_upload: true }] }
        }),
        // Comfy.UploadAudio adds its button for a required input named `audio` only.
        Clip: yield* classOf("Clip", {
          required: { clip: ["COMBO", { options: ["a.wav", "b.wav"], audio_upload: true }], count: ["INT", {}] }
        }),
        // Load3D's model_file: its buttons are Load3D's own, not Comfy.UploadImage's.
        Model: yield* classOf("Model", {
          required: { model_file: ["COMBO", { options: ["none", "3d/a.glb"], file_upload: true }], size: ["INT", {}] }
        })
      }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          { id: 1, type: "MaybeImage", widgets_values: [0.5, "cat.png"] },
          { id: 2, type: "Clip", widgets_values: ["b.wav", 3] },
          { id: 3, type: "Model", widgets_values: ["3d/a.glb", 7] }
        ]
      })
      const api = yield* EditorWorkflow.toApi(editor, classes)
      assert.deepStrictEqual(api["1"]?.inputs, { strength: 0.5, image: "cat.png" })
      assert.deepStrictEqual(api["2"]?.inputs, { clip: "b.wav", count: 3 })
      assert.deepStrictEqual(api["3"]?.inputs, { model_file: "3d/a.glb", size: 7 })
    })
  )

  it.effect("sends a MultiCombo's choices as a list, and none when it saved none, as the editor does", () =>
    Effect.gen(function* () {
      const definition = yield* Effect.orDie(
        Schema.decodeEffect(NodeSpec.NodeDefinition)({
          name: "Tags",
          output: ["STRING"],
          input: {
            required: {
              tags: ["COMBO", { options: ["a", "b", "c"], default: ["b"], multiselect: true, multi_select: {} }],
              count: ["INT", { default: 1 }]
            }
          }
        })
      )
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          { id: 1, type: "Tags", widgets_values: [["a", "c"], 2] },
          { id: 2, type: "Tags", widgets_values: [] }
        ]
      })
      const api = yield* EditorWorkflow.toApi(editor, { Tags: NodeSpec.fromDefinition("Tags", definition) })
      assert.deepStrictEqual(api["1"]?.inputs, { tags: { __value__: ["a", "c"] }, count: 2 })
      assert.deepStrictEqual(api["2"]?.inputs, { tags: { __value__: [] }, count: 1 })
    })
  )

  it.effect("reports every problem at once", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf({
        nodes: [
          { id: 1, type: "UpscaleModelLoader", widgets_values: ["4x.pth"] },
          { id: 2, type: "EmptyLatentImage", widgets_values: [512, 512, 1, "lanczos"] },
          { id: 3, type: "CLIPTextEncode", widgets_values: ["a {cat|dog} in a hat"] },
          { id: 4, type: "SaveImage", widgets_values: ["%date:yyyy-MM-dd%/img"] },
          { id: 5, type: "GetNode", widgets_values: ["missing"] },
          { id: 6, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 1 }], widgets_values: ["x"] }
        ],
        links: [[1, 5, 0, 6, 0, "IMAGE"]]
      })
      assert.deepStrictEqual(
        Array.map(problems, (problem) => EditorWorkflow.describeProblem(problem)),
        [
          "Node 1 is a UpscaleModelLoader, which this server does not have. Install the custom node that provides it, or remove node 1.",
          "Node 2 (EmptyLatentImage) saved 4 widget values where its class has 3. Open it in ComfyUI and save it again.",
          "Node 3's text: the editor picks one of each {a|b} and drops comments here when it queues; write the text it should send.",
          "Node 4's filename_prefix: the editor fills in %…% patterns here when it queues; write the prefix it should send.",
          'Node 6\'s images: no SetNode is named "missing". Reconnect it in ComfyUI and save the workflow again.'
        ]
      )
    })
  )

  it.effect("refuses legacy group nodes", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf({ nodes: [], extra: { groupNodes: { "My group": { nodes: [] } } } })
      assert.deepStrictEqual(problems, [{ _tag: "GroupNodes" }])
    })
  )

  it.effect("refuses a file that is not a workflow", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf({ nodes: [{ id: 1 }] })
      assert.isTrue(EditorWorkflow.Problem.guards.Malformed(problems[0]))
    })
  )

  // Looking these up on a plain object finds Object.prototype, which crashed the conversion.
  it.effect("calls a class named after an Object.prototype key unknown", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf({
        nodes: [
          { id: 1, type: "toString" },
          { id: 2, type: "constructor" },
          { id: 3, type: "__proto__" }
        ],
        links: []
      })
      assert.deepStrictEqual(problems, [
        { _tag: "UnknownNodeClass", node: "1", classType: "toString" },
        { _tag: "UnknownNodeClass", node: "2", classType: "constructor" },
        { _tag: "UnknownNodeClass", node: "3", classType: "__proto__" }
      ])
    })
  )

  it.effect("resolves editor-only classes with the VirtualNodes provided", () =>
    Effect.gen(function* () {
      const workflow = loadThenSave(
        [{ id: 2, type: "Relay", inputs: [{ name: "in", type: "IMAGE", link: 1 }] }],
        [
          [1, 1, 0, 2, 0, "IMAGE"],
          [9, 2, 0, 9, 0, "IMAGE"]
        ]
      )
      const unknown = yield* problemsOf(workflow)
      assert.deepStrictEqual(unknown, [{ _tag: "UnknownNodeClass", node: "2", classType: "Relay" }])
      const api = yield* convert(workflow).pipe(
        Effect.provideService(EditorWorkflow.VirtualNodes, {
          ...EditorWorkflow.builtinVirtualNodes,
          Relay: (node) => EditorWorkflow.Resolution.cases.Follow.make({ node: node.id, input: 0 })
        })
      )
      assert.deepStrictEqual(api, { "1": loaded, "9": saved(["1", 0]) })
    })
  )

  it.effect("follows an editor-only class even when the server has a class of its name, as the editor does", () =>
    Effect.gen(function* () {
      // A custom node's own Reroute: the editor registers its Reroute after
      // the server's classes, and it replaces this one.
      const definition = yield* Effect.orDie(
        Schema.decodeEffect(NodeSpec.NodeDefinition)({
          name: "Reroute",
          output: ["*"],
          input: { required: { value: ["*"] } }
        })
      )
      const editor = yield* EditorWorkflow.decode(
        loadThenSave(
          [{ id: 2, type: "Reroute", inputs: [{ name: "", type: "*", link: 1 }] }],
          [
            [1, 1, 0, 2, 0, "IMAGE"],
            [9, 2, 0, 9, 0, "IMAGE"]
          ]
        )
      )
      const api = yield* EditorWorkflow.toApi(editor, {
        ...(yield* specs),
        Reroute: NodeSpec.fromDefinition("Reroute", definition)
      })
      assert.deepStrictEqual(api, { "1": loaded, "9": saved(["1", 0]) })
    })
  )
})

describe("EditorWorkflow.describeProblem", () => {
  // Keyed by tag, so a new kind of problem does not type-check until its text is pinned here.
  const examples: {
    readonly [Tag in EditorWorkflow.Problem["_tag"]]: readonly [EditorWorkflow.Problem, string]
  } = {
    Malformed: [
      EditorWorkflow.Problem.cases.Malformed.make({ message: 'Missing key at ["nodes"]' }),
      'This is not a workflow in ComfyUI\'s editor format: Missing key at ["nodes"]. Save it from ComfyUI again (File > Save).'
    ],
    GroupNodes: [
      EditorWorkflow.Problem.cases.GroupNodes.make({}),
      "This workflow uses legacy group nodes. Open it in ComfyUI and save it again to turn them into subgraphs."
    ],
    UnknownNodeClass: [
      EditorWorkflow.Problem.cases.UnknownNodeClass.make({ node: "1", classType: "UpscaleModelLoader" }),
      "Node 1 is a UpscaleModelLoader, which this server does not have. Install the custom node that provides it, or remove node 1."
    ],
    WidgetsMismatch: [
      EditorWorkflow.Problem.cases.WidgetsMismatch.make({
        node: "2",
        classType: "EmptyLatentImage",
        expected: 3,
        actual: 2
      }),
      "Node 2 (EmptyLatentImage) saved 2 widget values where its class has 3. Open it in ComfyUI and save it again."
    ],
    QueueTimeValue: [
      EditorWorkflow.Problem.cases.QueueTimeValue.make({
        node: "4",
        input: "filename_prefix",
        reason: "the editor fills in %…% patterns here when it queues; write the prefix it should send"
      }),
      "Node 4's filename_prefix: the editor fills in %…% patterns here when it queues; write the prefix it should send."
    ],
    Unresolved: [
      EditorWorkflow.Problem.cases.Unresolved.make({
        node: "6",
        input: "images",
        reason: 'no SetNode is named "missing"'
      }),
      'Node 6\'s images: no SetNode is named "missing". Reconnect it in ComfyUI and save the workflow again.'
    ]
  }

  it("says what is wrong and how to fix it, for every kind of problem", () => {
    for (const [problem, text] of Record.values(examples)) {
      assert.strictEqual(EditorWorkflow.describeProblem(problem), text)
    }
  })
})

describe("EditorWorkflow", () => {
  it("tells the editor format from the API format", () => {
    assert.isTrue(EditorWorkflow.isEditorFormat(txt2imgEditor))
    assert.isFalse(EditorWorkflow.isEditorFormat(txt2img))
  })

  it.effect("reads template settings from extra", () =>
    Effect.gen(function* () {
      const editor = yield* EditorWorkflow.decode({
        nodes: [],
        extra: { "effect-comfy": { description: "A cat", params: { prompt: { input: "6.text" } } } }
      })
      assert.deepStrictEqual(
        yield* EditorWorkflow.settings(editor),
        Option.some({ description: "A cat", params: { prompt: { input: "6.text" } } })
      )
      const bad = yield* Effect.flip(
        EditorWorkflow.settings(yield* EditorWorkflow.decode({ nodes: [], extra: { "effect-comfy": 1 } }))
      )
      assert.isTrue(Template.Problem.guards.BadSettings(bad.problems[0]))
    })
  )
})
