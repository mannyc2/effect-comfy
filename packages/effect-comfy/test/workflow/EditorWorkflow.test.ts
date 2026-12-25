import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, Schema, String } from "effect"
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

// The spec of a class as `/object_info` defines it, outputs and all.
const definedAs = (name: string, definition: Readonly<Record<string, unknown>>) =>
  Effect.map(Effect.orDie(Schema.decodeUnknownEffect(NodeSpec.NodeDefinition)({ name, ...definition })), (decoded) =>
    NodeSpec.fromDefinition(name, decoded)
  )

// CustomCombo and SaveGLB as ComfyUI 0.46.4 declares them, which the editor
// gives inputs of their own, and a class that makes a mesh to save.
const givingClasses = Effect.all({
  Mesh: classOf("Mesh", { required: { file: ["STRING", {}] } }, ["MESH"]),
  CustomCombo: definedAs("CustomCombo", {
    output: ["STRING", "INT"],
    output_name: ["STRING", "INDEX"],
    input: { required: { choice: ["COMBO", { multiselect: false, options: [] }] } }
  }),
  SaveGLB: definedAs("SaveGLB", {
    output: [],
    output_node: true,
    input: { required: { mesh: ["MESH,FILE_3D"], filename_prefix: ["STRING", { default: "3d/ComfyUI" }] } }
  })
})

const convert = Effect.fnUntraced(function* (workflow: unknown) {
  const editor = yield* EditorWorkflow.decode(workflow)
  return yield* EditorWorkflow.toApi(editor, yield* specs)
})

// What a node of this class sends when a link feeds a widget called "frames",
// which none of the samples' classes has.
const linkedInto = (type: string) =>
  Effect.map(
    convert({
      nodes: [
        { id: 1, type: "LoadImage", widgets_values: ["cat.png", "image"] },
        { id: 2, type, inputs: [{ name: "frames", type: "INT", widget: { name: "frames" }, link: 1 }] }
      ],
      links: [[1, 1, 0, 2, 0, "INT"]]
    }),
    (api) => api["2"]?.inputs
  )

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

// A SaveImage that link `link` feeds, and what it sends.
const save = (id: number, link: number | null, prefix: string) => ({
  id,
  type: "SaveImage",
  inputs: [{ name: "images", type: "IMAGE", link }],
  widgets_values: [prefix]
})

const saveOf = (inputs: Readonly<Record<string, unknown>>) => ({ class_type: "SaveImage", inputs })

// A DynamicCombo of options that take these inputs.
const choice = (options: Readonly<Record<string, unknown>>) => [
  "COMFY_DYNAMICCOMBO_V3",
  { options: Array.map(Record.toEntries(options), ([key, required]) => ({ key, inputs: { required } })) }
]

const withoutMeta = (workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>) =>
  Record.map(workflow, ({ class_type, inputs }) => ({ class_type, inputs }))

// An EmptyLatentImage whose `width` widget, saved at `width`, link `link` feeds.
const linkedLatent = (id: number, link: number, width: number) => ({
  id,
  type: "EmptyLatentImage",
  inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link }],
  widgets_values: [width, 512, 1]
})

// The loaded image, saved through a GetNode in `mode` that reads the SetNode
// it was given to.
const throughGetNode = (mode: number) =>
  loadThenSave(
    [
      { id: 2, type: "SetNode", inputs: [{ name: "IMAGE", type: "IMAGE", link: 1 }], widgets_values: ["photo"] },
      { id: 3, type: "GetNode", mode, widgets_values: ["photo"] }
    ],
    [
      [1, 1, 0, 2, 0, "IMAGE"],
      [9, 3, 0, 9, 0, "IMAGE"]
    ]
  )

// What row `index` of LoadLoraModel's loras sends.
const lora = (index: number, name: unknown, strength: number, enabled: boolean) => ({
  [`loras.${index}.lora_name`]: name,
  [`loras.${index}.strength`]: strength,
  [`loras.${index}.enabled`]: enabled
})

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

  it.effect("keeps the first of links that share an id", () =>
    Effect.gen(function* () {
      const api = yield* convert({
        nodes: [
          { id: 1, type: "LoadImage", widgets_values: ["cat.png", "image"] },
          { id: 2, type: "LoadImage", widgets_values: ["dog.png", "image"] },
          { id: 9, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 1 }], widgets_values: ["out"] }
        ],
        links: [
          [1, 1, 0, 9, 0, "IMAGE"],
          [1, 2, 0, 9, 0, "IMAGE"]
        ]
      })
      assert.deepStrictEqual(api["9"]?.inputs, { images: ["1", 0], filename_prefix: "out" })
    })
  )

  it.effect("gives a root node whose id is taken a new one, as the editor does on opening", () =>
    Effect.gen(function* () {
      const image = { id: 1, type: "LoadImage", widgets_values: ["cat.png", "image"] }
      // The second node 3 gets the first id not given out yet, 4. So node 4
      // becomes 5, and its links go with it. A link to node 3 is the first's.
      const moved = yield* convert({
        version: 0.4,
        last_node_id: 2,
        nodes: [image, save(3, 5, "first"), save(3, 6, "again"), step({ id: 4, scale: 3 }, 7), save(9, 8, "end")],
        links: [
          [5, 1, 0, 3, 0, "IMAGE"],
          [6, 1, 0, 3, 0, "IMAGE"],
          [7, 1, 0, 4, 0, "IMAGE"],
          [8, 4, 0, 9, 0, "IMAGE"]
        ]
      })
      assert.deepStrictEqual(withoutMeta(moved), {
        "1": { class_type: "LoadImage", inputs: { image: "cat.png" } },
        "3": saveOf({ images: ["1", 0], filename_prefix: "first" }),
        "4": saveOf({ filename_prefix: "again" }),
        "5": {
          class_type: "ImageScaleBy",
          inputs: { image: ["1", 0], upscale_method: "area", scale_by: 3, sharpen: false }
        },
        "9": saveOf({ images: ["5", 0], filename_prefix: "end" })
      })
      // An id that a subgraph's node has is taken too.
      const beside = yield* convert({
        version: 0.4,
        last_node_id: 2,
        nodes: [image, save(3, 5, "first"), save(3, null, "again"), step({ id: 6, type: "a" }, 7)],
        links: [
          [5, 1, 0, 3, 0, "IMAGE"],
          [7, 1, 0, 6, 0, "IMAGE"]
        ],
        definitions: { subgraphs: [subgraph("a", [{ id: 4, scale: 3 }])] }
      })
      assert.deepStrictEqual(Record.keys(beside), ["1", "3", "5", "6:4"])
    })
  )

  it.effect("follows the link an input names only when it ends there, as the editor does", () =>
    Effect.gen(function* () {
      // Two nodes name link 1, which ends at the second.
      const api = yield* convert({
        nodes: [
          { id: 1, type: "LoadImage", widgets_values: ["cat.png", "image"] },
          { id: 8, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 1 }], widgets_values: ["one"] },
          { id: 9, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 1 }], widgets_values: ["two"] }
        ],
        links: [[1, 1, 0, 9, 0, "IMAGE"]]
      })
      assert.deepStrictEqual(api["8"]?.inputs, { filename_prefix: "one" })
      assert.deepStrictEqual(api["9"]?.inputs, { images: ["1", 0], filename_prefix: "two" })
      // A subgraph's widget that names a link that is not there has its own value.
      const inner = subgraph("scale", [{ id: 4, scale: 7 }])
      const scaledBy = yield* convert({
        nodes: [
          { id: 1, type: "LoadImage", widgets_values: ["cat.png", "image"] },
          {
            id: 2,
            type: "scale",
            inputs: [
              { name: "image", type: "IMAGE", link: 1 },
              { name: "scale_by", type: "FLOAT", widget: { name: "scale_by" }, link: 99 }
            ],
            widgets_values: [3]
          }
        ],
        links: [[1, 1, 0, 2, 0, "IMAGE"]],
        definitions: {
          subgraphs: [
            {
              ...inner,
              inputs: [...inner.inputs, { name: "scale_by", type: "FLOAT" }],
              nodes: Array.map(inner.nodes, (node) => ({
                ...node,
                inputs: [...node.inputs, { name: "scale_by", type: "FLOAT", widget: { name: "scale_by" }, link: 3 }]
              })),
              links: [
                ...inner.links,
                { id: 3, origin_id: -10, origin_slot: 1, target_id: 4, target_slot: 1, type: "FLOAT" }
              ]
            }
          ]
        }
      })
      assert.deepStrictEqual(scaledBy["2:4"], scaled(["1", 0], 3))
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

  it.effect("sends an instance's widget value, or its inner widget's, to every inner input it feeds, as it is", () =>
    Effect.gen(function* () {
      const classes = { ...(yield* specs), Show: yield* classOf("Show", { required: { source: ["*", {}] } }) }
      // The subgraph's `width` feeds a widget, which the editor shows on the
      // instance, and a socket; its `text` feeds a dynamic prompt.
      const size = {
        id: "size",
        inputs: [
          { name: "width", type: "INT" },
          { name: "text", type: "STRING" }
        ],
        outputs: [],
        nodes: [
          {
            id: 2,
            type: "EmptyLatentImage",
            inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: 1 }],
            widgets_values: [640, 480, 1]
          },
          { id: 3, type: "Show", inputs: [{ name: "source", type: "*", link: 2 }] },
          {
            id: 4,
            type: "CLIPTextEncode",
            inputs: [{ name: "text", type: "STRING", widget: { name: "text" }, link: 3 }],
            widgets_values: ["a {cat|dog}"]
          }
        ],
        links: [
          { id: 1, origin_id: -10, origin_slot: 0, target_id: 2, target_slot: 0, type: "INT" },
          { id: 2, origin_id: -10, origin_slot: 0, target_id: 3, target_slot: 0, type: "INT" },
          { id: 3, origin_id: -10, origin_slot: 1, target_id: 4, target_slot: 0, type: "STRING" }
        ]
      }
      // A subgraph whose `width` feeds the widget an instance of `size`
      // inside it shows.
      const outer = {
        id: "outer",
        inputs: [{ name: "width", type: "INT" }],
        outputs: [],
        nodes: [
          {
            id: 5,
            type: "size",
            inputs: [
              { name: "width", type: "INT", widget: { name: "width" }, link: 4 },
              { name: "text", type: "STRING", widget: { name: "text" }, link: null }
            ],
            widgets_values: [800, "a {big|small} dog"]
          }
        ],
        links: [{ id: 4, origin_id: -10, origin_slot: 0, target_id: 5, target_slot: 0, type: "INT" }]
      }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          // Saved with no values, so its widgets keep the inner widgets'.
          { id: 10, type: "size", widgets_values: [] },
          { id: 11, type: "size", widgets_values: [1024, "a {red|blue} hat"] },
          { id: 12, type: "outer", widgets_values: [] }
        ],
        definitions: { subgraphs: [size, outer] }
      })
      const api = yield* EditorWorkflow.toApi(editor, classes)
      // The editor sends the widget's value without the rewrites it makes
      // to the inner widgets' own, such as picking one of a {cat|dog}.
      assert.deepStrictEqual(
        Record.map(api, ({ inputs }) => inputs),
        {
          "10:2": { width: 640, height: 480, batch_size: 1 },
          "10:3": { source: 640 },
          "10:4": { text: "a {cat|dog}" },
          "11:2": { width: 1024, height: 480, batch_size: 1 },
          "11:3": { source: 1024 },
          "11:4": { text: "a {red|blue} hat" },
          // Node 12's widget shows the nested instance's, which saved 800.
          "12:5:2": { width: 800, height: 480, batch_size: 1 },
          "12:5:3": { source: 800 },
          "12:5:4": { text: "a {big|small} dog" }
        }
      )
    })
  )

  it.effect("lays out and sends the editor's own widgets as it does", () =>
    Effect.gen(function* () {
      // Types the editor draws its own widgets for, as ComfyUI 0.46.4
      // declares them (ImageCropV2's crop_region, ImageCompare's
      // compare_view, Painter's mask and bg_color, CameraAngle's view), which
      // a spec cannot tell from a link or a plain string.
      const definition = yield* Effect.orDie(
        Schema.decodeEffect(NodeSpec.NodeDefinition)({
          name: "Crop",
          output_node: true,
          output: [],
          input: {
            required: {
              crop_region: ["BOUNDING_BOX", { default: { x: 0, y: 0, width: 512, height: 512 }, socketless: true }],
              compare_view: ["IMAGECOMPARE", { socketless: true }],
              mask: ["STRING", { widgetType: "PAINTER", image_upload: true, default: "", socketless: true }],
              size: ["INT", { default: 64 }],
              bg_color: ["COLOR", { default: "#000000", socketless: true }]
            },
            optional: { view: ["STRING", { widgetType: "CAMERA_ANGLE_VIEW", default: "", socketless: true }] }
          }
        })
      )
      const region = { x: 8, y: 16, width: 100, height: 200 }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          // The box saves its x, y, width and height fields after it; the
          // comparison saves nothing, and the camera view is saved but never sent.
          {
            id: 1,
            type: "Crop",
            widgets_values: [region, 8, 16, 100, 200, "mask.png [input]", 32, "#ff0000", "front"]
          },
          // Saved before the class had a color: the color starts at its default.
          { id: 2, type: "Crop", widgets_values: [region, 8, 16, 100, 200, "", 32] }
        ],
        links: []
      })
      const api = yield* EditorWorkflow.toApi(editor, { Crop: NodeSpec.fromDefinition("Crop", definition) })
      const sent = { crop_region: region, compare_view: { __value__: ["", ""] } }
      assert.deepStrictEqual(api["1"]?.inputs, { ...sent, mask: "mask.png [input]", size: 32, bg_color: "#ff0000" })
      assert.deepStrictEqual(api["2"]?.inputs, { ...sent, mask: "", size: 32, bg_color: "#000000" })
    })
  )

  it.effect("adds the widgets the editor adds to ComfyUI's 3D classes, and refuses Load3D's render", () =>
    Effect.gen(function* () {
      // SaveGLB and Load3D, as ComfyUI 0.46.4 declares them.
      const classes = {
        SaveGLB: yield* classOf("SaveGLB", {
          required: { mesh: ["MESH,FILE_3D"], filename_prefix: ["STRING", { default: "3d/ComfyUI" }] }
        }),
        Load3D: yield* classOf("Load3D", {
          required: {
            model_file: ["COMBO", { options: ["none", "3d/toy.glb"], file_upload: true }],
            image: ["LOAD_3D", {}],
            width: ["INT", { default: 1024 }],
            height: ["INT", { default: 1024 }]
          }
        })
      }
      const saves = yield* EditorWorkflow.decode({
        nodes: [
          // The editor's 3D preview, after the class's inputs.
          { id: 1, type: "SaveGLB", widgets_values: ["3d/out", ""] },
          // Saved before the editor added it.
          { id: 2, type: "SaveGLB", widgets_values: ["3d/old"] }
        ]
      })
      const api = yield* EditorWorkflow.toApi(saves, classes)
      assert.deepStrictEqual(api["1"]?.inputs, { filename_prefix: "3d/out", image: "" })
      assert.deepStrictEqual(api["2"]?.inputs, { filename_prefix: "3d/old", image: "" })
      // Load3D's three buttons come before its viewer.
      const load = yield* EditorWorkflow.decode({
        nodes: [
          {
            id: 3,
            type: "Load3D",
            widgets_values: ["3d/toy.glb", "upload3dmodel", "uploadExtraResources", "clear", "", 512, 256]
          }
        ]
      })
      const refused = yield* Effect.flip(EditorWorkflow.toApi(load, classes))
      assert.deepStrictEqual(
        Array.map(refused.problems, (problem) => EditorWorkflow.describeProblem(problem)),
        ["Node 3's image: the editor renders the scene in its 3D viewer for this when it queues, which only it can do."]
      )
    })
  )

  it.effect("sends a CustomCombo's options and where its choice is among them, as the editor's extension does", () =>
    Effect.gen(function* () {
      // CustomCombo, as ComfyUI 0.46.4 declares it: the editor adds its index and options.
      const classes = {
        CustomCombo: yield* classOf("CustomCombo", {
          required: { choice: ["COMBO", { multiselect: false, options: [] }] }
        })
      }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          // The editor adds an option each time the last one is given a
          // value, so they end at the first empty one, and its saved index is
          // worked out again.
          { id: 1, type: "CustomCombo", widgets_values: ["Turbo", 0, "Quality", "Default", "Turbo", "", "stale"] },
          // Without an empty one, it adds one; a choice among none is at -1.
          { id: 2, type: "CustomCombo", widgets_values: ["gone", 1, "a", "b"] }
        ]
      })
      const api = yield* EditorWorkflow.toApi(editor, classes)
      assert.deepStrictEqual(api["1"]?.inputs, {
        choice: "Turbo",
        index: 2,
        option1: "Quality",
        option2: "Default",
        option3: "Turbo",
        option4: ""
      })
      assert.deepStrictEqual(api["2"]?.inputs, { choice: "gone", index: -1, option1: "a", option2: "b", option3: "" })
    })
  )

  it.effect("makes a template of the inputs the editor gives a class itself, and carries them through", () =>
    Effect.gen(function* () {
      const classes = yield* givingClasses
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          { id: 1, type: "Mesh", outputs: [{ name: "MESH", type: "MESH", links: [1] }], widgets_values: ["toy.glb"] },
          {
            id: 2,
            type: "CustomCombo",
            outputs: [{ name: "STRING", type: "STRING", links: [2] }],
            widgets_values: ["Turbo", 0, "Quality", "Turbo", ""]
          },
          {
            id: 3,
            type: "SaveGLB",
            inputs: [
              { name: "mesh", type: "MESH", link: 1 },
              { name: "filename_prefix", type: "STRING", widget: { name: "filename_prefix" }, link: 2 }
            ],
            widgets_values: ["3d/out", ""]
          }
        ],
        links: [
          [1, 1, 0, 3, 0, "MESH"],
          [2, 2, 0, 3, 1, "STRING"]
        ]
      })
      const api = yield* EditorWorkflow.toApi(editor, classes)
      const given = { choice: "Turbo", index: 1, option1: "Quality", option2: "Turbo", option3: "" }
      assert.deepStrictEqual(api["2"]?.inputs, given)
      assert.deepStrictEqual(api["3"]?.inputs, { mesh: ["1", 0], filename_prefix: ["2", 0], image: "" })
      // None of them is a parameter, nor is the choice the editor works the index out from.
      const template = yield* Template.make(api, classes)
      assert.deepStrictEqual(
        Array.map(template.parameters, (parameter) => parameter.address),
        ["1.file"]
      )
      const applied = yield* Template.apply(template, { "1.file": "other.glb" })
      assert.deepStrictEqual(applied["1"]?.inputs, { file: "other.glb" })
      assert.deepStrictEqual(applied["2"]?.inputs, given)
      assert.deepStrictEqual(applied["3"]?.inputs, api["3"]?.inputs)
      const refused = yield* Effect.flip(Template.apply(template, { "2.choice": "Quality", "2.index": 0 }))
      assert.deepStrictEqual(refused.problems, [
        Template.Problem.cases.NotSettable.make({
          name: "2.choice",
          address: "2.choice",
          reason: "the editor works out the node's index from it when it queues, which a template cannot do yet"
        }),
        Template.Problem.cases.NotSettable.make({
          name: "2.index",
          address: "2.index",
          reason: "the editor gives the node this input and its value itself"
        })
      ])
    })
  )

  it.effect("still refuses a misspelled input of a class the editor gives inputs of its own", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        Template.make(
          {
            "1": { class_type: "Mesh", inputs: { file: "toy.glb" } },
            "2": { class_type: "CustomCombo", inputs: { choice: "a", indx: 0, option1: "a" } },
            "3": { class_type: "SaveGLB", inputs: { mesh: ["1", 0], filename_prefix: "3d/out", imag: "" } }
          },
          yield* givingClasses
        )
      )
      assert.deepStrictEqual(failure.problems, [
        Template.Problem.cases.UnknownInput.make({
          nodeId: "2",
          classType: "CustomCombo",
          input: "indx",
          closest: ["index"]
        }),
        Template.Problem.cases.UnknownInput.make({
          nodeId: "3",
          classType: "SaveGLB",
          input: "imag",
          closest: ["image"]
        })
      ])
    })
  )

  it.effect("sends no recording for RecordAudio, as the editor does for a workflow it opens", () =>
    Effect.gen(function* () {
      // RecordAudio, as ComfyUI 0.46.4 declares it: its recording and record button.
      const classes = { RecordAudio: yield* classOf("RecordAudio", { required: { audio: ["AUDIO_RECORD", {}] } }) }
      const editor = yield* EditorWorkflow.decode({
        nodes: [{ id: 1, type: "RecordAudio", widgets_values: ["", ""] }]
      })
      const api = yield* EditorWorkflow.toApi(editor, classes)
      assert.deepStrictEqual(api["1"]?.inputs, { audio: "" })
    })
  )

  it.effect("sends each row of a DynamicGroup under its index, for as many rows as the editor holds", () =>
    Effect.gen(function* () {
      // LoadLoraModel, as ComfyUI 0.46.4 declares it. The editor saves the
      // group's row count, which it never sends, then each row's fields.
      const classes = {
        LoadLoraModel: yield* classOf("LoadLoraModel", {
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
                max: 20,
                group_name: "LoRA"
              }
            ]
          }
        }),
        Name: yield* classOf("Name", { required: {} }, ["COMBO"])
      }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          { id: 1, type: "LoadLoraModel", widgets_values: [2, "a.safetensors", 0.5, true, "b.safetensors", 1, false] },
          // A group holds at least `min` rows; a field the save has no value
          // for starts at its default.
          { id: 2, type: "LoadLoraModel", widgets_values: [0, "a.safetensors"] },
          // A linked field sends its link.
          {
            id: 3,
            type: "LoadLoraModel",
            inputs: [
              { name: "model", type: "MODEL", link: null },
              { name: "loras.0.lora_name", type: "COMBO", widget: { name: "loras.0.lora_name" }, link: 1 }
            ],
            widgets_values: [1, "a.safetensors", 0.75, true]
          },
          { id: 4, type: "Name" },
          // Saved by name.
          {
            id: 5,
            type: "LoadLoraModel",
            widgets_values: {
              loras: 1,
              "loras.0.lora_name": "c.safetensors",
              "loras.0.strength": 2,
              "loras.0.enabled": false
            }
          }
        ],
        links: [[1, 4, 0, 3, 1, "COMBO"]]
      })
      const api = yield* EditorWorkflow.toApi(editor, classes)
      assert.deepStrictEqual(api["1"]?.inputs, {
        ...lora(0, "a.safetensors", 0.5, true),
        ...lora(1, "b.safetensors", 1, false)
      })
      assert.deepStrictEqual(api["2"]?.inputs, lora(0, "a.safetensors", 1, true))
      assert.deepStrictEqual(api["3"]?.inputs, lora(0, ["4", 0], 0.75, true))
      assert.deepStrictEqual(api["5"]?.inputs, lora(0, "c.safetensors", 2, false))
    })
  )

  it.effect("counts the widgets that stay of the option a DynamicCombo starts with, as the editor does", () =>
    Effect.gen(function* () {
      const seed = ["INT", { default: 0, min: 0, max: 1000000, control_after_generate: true }]
      const style = [["x", "y", "z"], { control_after_generate: true }]
      const steps = ["INT", { default: 3, min: 0, max: 1000 }]
      const flag = ["BOOLEAN", { default: false }]
      // What the editor saved for a node it had loaded, and what it queued for
      // these values (ComfyUI_frontend 1.61.13): the seed of the option has a
      // control beside it, and the one of the option it starts with is still
      // there, after all the option's widgets.
      const sends = Effect.fnUntraced(function* (
        required: Readonly<Record<string, unknown>>,
        values: ReadonlyArray<unknown>
      ) {
        const editor = yield* EditorWorkflow.decode({
          nodes: [{ id: 1, type: "Custom", widgets_values: values }],
          links: []
        })
        const api = yield* EditorWorkflow.toApi(editor, { Custom: yield* classOf("Custom", { required }) })
        return api["1"]?.inputs
      })
      assert.deepStrictEqual(
        yield* sends({ model: choice({ v4: { seed } }), watermark: flag }, ["v4", 10, "fixed", "increment", true]),
        { model: "v4", "model.seed": 10, watermark: true }
      )
      assert.deepStrictEqual(
        yield* sends({ model: choice({ a: { seed }, b: { seed, steps } }), last: steps }, [
          "b",
          10,
          "fixed",
          5,
          "increment",
          21
        ]),
        { model: "b", "model.seed": 10, "model.steps": 5, last: 21 }
      )
      assert.deepStrictEqual(
        yield* sends({ model: choice({ a: { style } }), last: steps }, ["a", "x", "fixed", "", "increment", "", 21]),
        { model: "a", "model.style": "x", last: 21 }
      )
      const box = { x: 0, y: 0, width: 512, height: 512 }
      assert.deepStrictEqual(
        yield* sends({ model: choice({ a: { box: ["BOUNDING_BOX", { default: box }] } }), last: steps }, [
          "a",
          box,
          0,
          0,
          512,
          512,
          10,
          10,
          10,
          10,
          21
        ]),
        { model: "a", "model.box": box, last: 21 }
      )
      // Nothing stays of an option without any.
      assert.deepStrictEqual(
        yield* sends({ model: choice({ none: {}, a: { seed } }), last: steps }, ["a", 10, "fixed", 21]),
        { model: "a", "model.seed": 10, last: 21 }
      )
      // The editor saved this before it had loaded the node, and misreads it.
      assert.deepStrictEqual(
        yield* sends({ model: choice({ v4: { seed } }), watermark: flag }, ["v4", 10, "fixed", true]),
        { model: "v4", "model.seed": 10, watermark: false }
      )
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
        { _tag: "Unresolved", nodeId: "9", input: "images", reason: "its links form a loop" }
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

  it.effect("puts a PrimitiveNode's value only into the widgets it is linked to, as the editor does", () =>
    Effect.gen(function* () {
      // A subgraph whose `width` feeds the widget of the latent inside it.
      const size = {
        id: "size",
        inputs: [{ name: "width", type: "INT" }],
        outputs: [],
        nodes: [
          {
            id: 6,
            type: "EmptyLatentImage",
            inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: 1 }],
            widgets_values: [320, 320, 1]
          }
        ],
        links: [{ id: 1, origin_id: -10, origin_slot: 0, target_id: 6, target_slot: 0, type: "INT" }]
      }
      const passInt = yield* classOf("PassInt", { required: { value: ["INT", { forceInput: true }] } }, ["INT"])
      const classes = { ...(yield* specs), PassInt: passInt }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          { id: 1, type: "PrimitiveNode", widgets_values: [768, "fixed"] },
          linkedLatent(2, 1, 768),
          // Through a Reroute, a bypassed node or a subgraph's input, the
          // value goes nowhere: the inputs it reaches keep their widgets' own
          // values.
          { id: 3, type: "Reroute", inputs: [{ name: "", type: "*", link: 2 }] },
          linkedLatent(4, 3, 640),
          { id: 5, type: "size", inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: 4 }] },
          { id: 7, type: "PassInt", mode: 4, inputs: [{ name: "value", type: "INT", link: 5 }] },
          linkedLatent(8, 6, 256),
          // A socket with no widget takes nothing from it.
          { id: 9, type: "PassInt", inputs: [{ name: "value", type: "INT", link: 7 }] }
        ],
        links: [
          [1, 1, 0, 2, 0, "INT"],
          [2, 1, 0, 3, 0, "*"],
          [3, 3, 0, 4, 0, "INT"],
          [4, 1, 0, 5, 0, "INT"],
          [5, 1, 0, 7, 0, "INT"],
          [6, 7, 0, 8, 0, "INT"],
          [7, 1, 0, 9, 0, "INT"]
        ],
        definitions: { subgraphs: [size] }
      })
      const api = yield* EditorWorkflow.toApi(editor, classes)
      assert.deepStrictEqual(
        Record.map(api, ({ inputs }) => inputs),
        {
          "2": { width: 768, height: 512, batch_size: 1 },
          "4": { width: 640, height: 512, batch_size: 1 },
          "5:6": { width: 320, height: 320, batch_size: 1 },
          "8": { width: 256, height: 512, batch_size: 1 },
          "9": {}
        }
      )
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
      const api = yield* convert(throughGetNode(0))
      assert.deepStrictEqual(api, { "1": loaded, "9": saved(["1", 0]) })
    })
  )

  it.effect("reads a bypassed GetNode, which KJNodes keeps active while the editor queues, but not a muted one", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* convert(throughGetNode(4)), { "1": loaded, "9": saved(["1", 0]) })
      assert.deepStrictEqual(yield* convert(throughGetNode(2)), {
        "1": loaded,
        "9": { ...saved(undefined), inputs: { filename_prefix: "out" } }
      })
    })
  )

  it.effect("puts a muted or bypassed PrimitiveNode's value into its widgets, as the editor does", () =>
    Effect.gen(function* () {
      for (const mode of [2, 4]) {
        const api = yield* convert({
          nodes: [{ id: 1, type: "PrimitiveNode", mode, widgets_values: [768, "fixed"] }, linkedLatent(2, 1, 512)],
          links: [[1, 1, 0, 2, 0, "INT"]]
        })
        assert.deepStrictEqual(api["2"]?.inputs, { width: 768, height: 512, batch_size: 1 })
      }
    })
  )

  it.effect("reads a custom node's values by name where a widget of its script's moves them", () =>
    Effect.gen(function* () {
      // A custom node's script can draw widgets of its own, here one before `batch_size`.
      const definition = yield* Effect.orDie(
        Schema.decodeEffect(NodeSpec.NodeDefinition)({
          name: "Latent",
          python_module: "custom_nodes.example",
          output: ["LATENT"],
          input: {
            required: {
              width: ["INT", { default: 512 }],
              height: ["INT", { default: 512 }],
              batch_size: ["INT", { default: 1 }]
            }
          }
        })
      )
      const classes = { Latent: NodeSpec.fromDefinition("Latent", definition) }
      const named = yield* EditorWorkflow.decode({
        nodes: [
          {
            id: 1,
            type: "Latent",
            widgets_values: [640, 480, "preview", 2],
            widgets_values_named: { width: 640, height: 480, preview: "preview", batch_size: 2 }
          }
        ]
      })
      // The script's widget is sent too, as the editor sends it.
      const api = yield* EditorWorkflow.toApi(named, classes)
      assert.deepStrictEqual(api["1"]?.inputs, { width: 640, height: 480, batch_size: 2, preview: "preview" })
      // Without names, it cannot tell whose the values are.
      const unnamed = yield* EditorWorkflow.decode({
        nodes: [{ id: 2, type: "Latent", widgets_values: [640, 480, "preview", 2] }]
      })
      const refused = yield* Effect.flip(EditorWorkflow.toApi(unnamed, classes))
      assert.deepStrictEqual(refused.problems, [
        EditorWorkflow.Problem.cases.WidgetsMismatch.make({ nodeId: "2", classType: "Latent", expected: 3, actual: 4 })
      ])
    })
  )

  it.effect("sends the rows of a LoRA list, which its class does not declare, and a template takes them", () =>
    Effect.gen(function* () {
      // rgthree-comfy's Power Lora Loader: `/object_info` shows `model` and
      // `clip`, its class takes any name, and its script saves these.
      const custom = { python_module: "custom_nodes.rgthree-comfy" }
      const classes = {
        "Power Lora Loader (rgthree)": yield* definedAs("Power Lora Loader (rgthree)", {
          ...custom,
          output: ["MODEL", "CLIP"],
          input: { required: {}, optional: { model: ["MODEL"], clip: ["CLIP"] } }
        }),
        Model: yield* definedAs("Model", { ...custom, output: ["MODEL"], input: { required: {} } }),
        Keep: yield* definedAs("Keep", {
          ...custom,
          output: [],
          output_node: true,
          input: { required: { model: ["MODEL"] } }
        })
      }
      const row = { on: true, lora: "styles/ink.safetensors", strength: 0.8, strengthTwo: null }
      const off = { on: false, lora: "grain.safetensors", strength: 1, strengthTwo: null }
      const values = {
        divider: {},
        PowerLoraLoaderHeaderWidget: { type: "PowerLoraLoaderHeaderWidget" },
        lora_1: row,
        lora_2: off,
        "divider#1": {},
        "\u2795 Add Lora": ""
      }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          { id: 1, type: "Model", outputs: [{ name: "MODEL", type: "MODEL", links: [1] }] },
          {
            id: 2,
            type: "Power Lora Loader (rgthree)",
            inputs: [
              { name: "model", type: "MODEL", link: 1 },
              { name: "clip", type: "CLIP", link: null }
            ],
            outputs: [{ name: "MODEL", type: "MODEL", links: [2] }],
            widgets_values: Record.values(values),
            widgets_values_named: values
          },
          { id: 3, type: "Keep", inputs: [{ name: "model", type: "MODEL", link: 2 }] }
        ],
        links: [
          [1, 1, 0, 2, 0, "MODEL"],
          [2, 2, 0, 3, 0, "MODEL"]
        ]
      })
      for (const restoreNamed of [true, false]) {
        const api = yield* EditorWorkflow.toApi(editor, classes).pipe(
          Effect.provideService(EditorWorkflow.NamedValuesRestore, restoreNamed)
        )
        assert.deepStrictEqual(api["2"]?.inputs, { ...values, model: ["1", 0] })
        const template = yield* Template.make(api, classes)
        const ran = yield* Template.apply(template, {})
        assert.deepStrictEqual(ran["2"]?.inputs["lora_1"], row)
        // The picture it makes opens as it was.
        assert.deepStrictEqual(yield* EditorWorkflow.withValues(editor, ran, classes), editor)
      }
    })
  )

  it.effect("sends what a custom node's script saves in an object by name, unless a link feeds it", () =>
    Effect.gen(function* () {
      // VideoHelperSuite's Video Combine, whose script adds the widgets of the format.
      const classes = {
        VHS_VideoCombine: yield* definedAs("VHS_VideoCombine", {
          python_module: "custom_nodes.comfyui-videohelpersuite",
          output: ["VHS_FILENAMES"],
          output_node: true,
          input: {
            required: { frame_rate: ["FLOAT", { default: 8 }], format: [["image/gif", "video/h264-mp4"], {}] }
          }
        }),
        Quality: yield* definedAs("Quality", {
          python_module: "custom_nodes.example",
          output: ["INT"],
          input: { required: {} }
        })
      }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          { id: 1, type: "Quality", outputs: [{ name: "INT", type: "INT", links: [1] }] },
          {
            id: 2,
            type: "VHS_VideoCombine",
            inputs: [{ name: "crf", type: "INT", link: 1, widget: { name: "crf" } }],
            widgets_values: { frame_rate: 24, format: "video/h264-mp4", pix_fmt: "yuv420p", crf: 19 }
          }
        ],
        links: [[1, 1, 0, 2, 0, "INT"]]
      })
      const api = yield* EditorWorkflow.toApi(editor, classes)
      assert.deepStrictEqual(api["2"]?.inputs, {
        frame_rate: 24,
        format: "video/h264-mp4",
        pix_fmt: "yuv420p",
        crf: ["1", 0]
      })
    })
  )

  it.effect("skips values saved past the widgets of one of ComfyUI's classes, as the editor does", () =>
    Effect.gen(function* () {
      // An older editor saved a value for a widget it has since dropped.
      const api = yield* convert({ nodes: [{ id: 1, type: "EmptyLatentImage", widgets_values: [640, 480, 2, "old"] }] })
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

  it.effect("reads widgets saved both ways by name, as the editor does, or by position when told to", () =>
    Effect.gen(function* () {
      const both = convert({
        nodes: [
          {
            id: 1,
            type: "EmptyLatentImage",
            widgets_values: [640, 480, 2],
            // No name for `batch_size`, which starts at its default.
            widgets_values_named: { width: 768, height: 1024 }
          },
          // One that saved no names is read by position.
          { id: 2, type: "EmptyLatentImage", widgets_values: [640, 480, 2] }
        ]
      })
      const named = yield* both
      assert.deepStrictEqual(named["1"]?.inputs, { width: 768, height: 1024, batch_size: 1 })
      assert.deepStrictEqual(named["2"]?.inputs, { width: 640, height: 480, batch_size: 2 })
      const positional = yield* Effect.provideService(both, EditorWorkflow.NamedValuesRestore, false)
      assert.deepStrictEqual(positional["1"]?.inputs, { width: 640, height: 480, batch_size: 2 })
    })
  )

  it.effect("reads a PrimitiveNode's value by name too", () =>
    Effect.gen(function* () {
      const primitive = convert({
        nodes: [
          {
            id: 1,
            type: "PrimitiveNode",
            outputs: [{ name: "INT", type: "INT", links: [1] }],
            widgets_values: [640, "fixed"],
            widgets_values_named: { value: 768, control_after_generate: "fixed" }
          },
          {
            id: 2,
            type: "EmptyLatentImage",
            inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: 1 }],
            widgets_values: [512, 480, 2]
          }
        ],
        links: [[1, 1, 0, 2, 0, "INT"]]
      })
      assert.strictEqual((yield* primitive)["2"]?.inputs["width"], 768)
      const positional = yield* Effect.provideService(primitive, EditorWorkflow.NamedValuesRestore, false)
      assert.strictEqual(positional["2"]?.inputs["width"], 640)
    })
  )

  it.effect("reads a subgraph instance's widgets by the names of its inputs, or else the inner widget's own", () =>
    Effect.gen(function* () {
      const size = {
        id: "5f0c1a34-7a51-4b57-9f0a-6d5b8a3c2e10",
        name: "Size",
        inputs: [
          { id: "a", name: "wide", type: "INT", linkIds: [1] },
          { id: "b", name: "tall", type: "INT", linkIds: [2] }
        ],
        outputs: [],
        nodes: [
          {
            id: 1,
            type: "EmptyLatentImage",
            inputs: [
              { name: "width", type: "INT", widget: { name: "width" }, link: 1 },
              { name: "height", type: "INT", widget: { name: "height" }, link: 2 }
            ],
            widgets_values: [512, 256, 2]
          }
        ],
        links: [
          { id: 1, origin_id: -10, origin_slot: 0, target_id: 1, target_slot: 0, type: "INT" },
          { id: 2, origin_id: -10, origin_slot: 1, target_id: 1, target_slot: 1, type: "INT" }
        ]
      }
      const instance = convert({
        nodes: [
          {
            id: 9,
            type: size.id,
            inputs: [
              { name: "wide", type: "INT", widget: { name: "wide" }, link: null },
              { name: "tall", type: "INT", widget: { name: "tall" }, link: null }
            ],
            widgets_values: [640, 480],
            widgets_values_named: { wide: 768 }
          }
        ],
        definitions: { subgraphs: [size] }
      })
      assert.deepStrictEqual((yield* instance)["9:1"]?.inputs, { width: 768, height: 256, batch_size: 2 })
      const positional = yield* Effect.provideService(instance, EditorWorkflow.NamedValuesRestore, false)
      assert.deepStrictEqual(positional["9:1"]?.inputs, { width: 640, height: 480, batch_size: 2 })
    })
  )

  it.effect("sends no link into a widget that one of ComfyUI's classes does not have, as the editor takes it off", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* linkedInto("EmptyLatentImage"), { width: 512, height: 512, batch_size: 1 })
      // A custom node's script can make widgets that its class does not tell of.
      assert.deepStrictEqual(yield* linkedInto("ExampleDynamic"), { frames: ["1", 0] })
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
        }),
        // A custom node that already declares `upload`: Comfy.UploadImage overwrites it rather than adding a second.
        CustomUpload: yield* definedAs("CustomUpload", {
          python_module: "custom_nodes.example",
          output: ["IMAGE"],
          input: {
            required: {
              image: [["a.png", "cat.png"], { image_upload: true }],
              upload: ["IMAGEUPLOAD"],
              count: ["INT", { default: 1 }]
            }
          }
        })
      }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          { id: 1, type: "MaybeImage", widgets_values: [0.5, "cat.png"] },
          { id: 2, type: "Clip", widgets_values: ["b.wav", 3] },
          { id: 3, type: "Model", widgets_values: ["3d/a.glb", 7] },
          { id: 4, type: "CustomUpload", widgets_values: ["cat.png", "image", 5] }
        ]
      })
      const api = yield* EditorWorkflow.toApi(editor, classes)
      assert.deepStrictEqual(api["1"]?.inputs, { strength: 0.5, image: "cat.png" })
      assert.deepStrictEqual(api["2"]?.inputs, { clip: "b.wav", count: 3 })
      assert.deepStrictEqual(api["3"]?.inputs, { model_file: "3d/a.glb", size: 7 })
      assert.deepStrictEqual(api["4"]?.inputs, { image: "cat.png", count: 5 })
      // Counting `upload` twice would hide a fourth saved widget value.
      const extra = yield* EditorWorkflow.decode({
        nodes: [{ id: 5, type: "CustomUpload", widgets_values: ["cat.png", "image", 5, "extra"] }]
      })
      const refused = yield* Effect.flip(EditorWorkflow.toApi(extra, classes))
      assert.deepStrictEqual(refused.problems, [
        EditorWorkflow.Problem.cases.WidgetsMismatch.make({
          nodeId: "5",
          classType: "CustomUpload",
          expected: 3,
          actual: 4
        })
      ])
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

  it.effect("rewrites what the editor rewrites when it queues, and refuses what only it can fill in", () =>
    Effect.gen(function* () {
      const classes = {
        ...(yield* specs),
        // Not one of the classes whose prefix the editor fills in.
        SaveText: yield* classOf("SaveText", { required: { filename_prefix: ["STRING", { default: "text" }] } })
      }
      const workflow = {
        nodes: [
          // Comments go, a choice between options that give one text is
          // made, and escaped braces lose their backslash.
          {
            id: 1,
            type: "CLIPTextEncode",
            widgets_values: ["a photo // of a dog\n/* note */{red} cat \\{x\\}{a|a}{||}"]
          },
          // ComfyUI fills in %year% and %width% itself.
          { id: 2, type: "SaveImage", widgets_values: ["renders/%year%-%width%"] },
          { id: 3, type: "SaveText", widgets_values: ["%date:yyyy%/%KSampler.seed%"] },
          // An escape inside `{...}` loses a backslash at each level, as
          // the editor unescapes the option it picks and then the whole text.
          { id: 4, type: "CLIPTextEncode", widgets_values: ["{\\\\\\{}"] },
          { id: 5, type: "CLIPTextEncode", widgets_values: ["x {{\\\\\\|}} y"] },
          { id: 6, type: "CLIPTextEncode", widgets_values: ["\\\\\\{"] }
        ]
      }
      const api = yield* EditorWorkflow.toApi(yield* EditorWorkflow.decode(workflow), classes)
      assert.deepStrictEqual(api["1"]?.inputs, { text: "a photo \nred cat {x}a" })
      assert.deepStrictEqual(api["2"]?.inputs, { filename_prefix: "renders/%year%-%width%" })
      assert.deepStrictEqual(api["3"]?.inputs, { filename_prefix: "%date:yyyy%/%KSampler.seed%" })
      assert.deepStrictEqual(api["4"]?.inputs, { text: "\\{" })
      assert.deepStrictEqual(api["5"]?.inputs, { text: "x | y" })
      // Outside a `{...}`, the text is unescaped once.
      assert.deepStrictEqual(api["6"]?.inputs, { text: "\\\\{" })
      // The editor fills in a widget's value, by a node's title or class, and dates even with dots.
      const problems = yield* problemsOf({
        nodes: [
          { id: 1, type: "KSampler", widgets_values: [7, "fixed", 20, 8, "euler", "normal", 1] },
          { id: 2, type: "SaveImage", widgets_values: ["%KSampler.seed%/img"] },
          { id: 3, type: "SaveImage", widgets_values: ["%date:yyyy.MM%/img"] }
        ]
      })
      assert.deepStrictEqual(
        Array.map(problems, (problem) => EditorWorkflow.describeProblem(problem)),
        [
          "Node 2's filename_prefix: the editor fills in %Node.widget% patterns here when it queues; write the prefix it should send.",
          "Node 3's filename_prefix: the editor fills in %date:…% patterns here when it queues; write the prefix it should send."
        ]
      )
    })
  )

  it.effect("reports every problem at once", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf({
        nodes: [
          { id: 1, type: "UpscaleModelLoader", widgets_values: ["4x.pth"] },
          { id: 2, type: "ExampleDynamic", widgets_values: [512, "lanczos"] },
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
          "Node 1 is a UpscaleModelLoader, which this server does not have. Install the custom node that provides it, or remove node 1. If it is installed, ComfyUI's log says why it does not work.",
          "Node 2 (ExampleDynamic) saved 2 widget values where its class has 0. Open it in ComfyUI and save it again.",
          "Node 3's text: the editor picks one option of each {a|b} at random here when it queues; write the text it should send.",
          "Node 4's filename_prefix: the editor fills in %date:…% patterns here when it queues; write the prefix it should send.",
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
        { _tag: "UnknownNodeClass", nodeId: "1", classType: "toString" },
        { _tag: "UnknownNodeClass", nodeId: "2", classType: "constructor" },
        { _tag: "UnknownNodeClass", nodeId: "3", classType: "__proto__" }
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
      assert.deepStrictEqual(unknown, [{ _tag: "UnknownNodeClass", nodeId: "2", classType: "Relay" }])
      const api = yield* convert(workflow).pipe(
        Effect.provideService(EditorWorkflow.VirtualNodes, {
          ...EditorWorkflow.builtinVirtualNodes,
          Relay: (node) => EditorWorkflow.Resolution.cases.Follow.make({ nodeId: node.id, input: 0 })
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

// What a node shows, as [name, value, what is done to the value after a run].
const shownOn = (
  found: Readonly<Record<string, ReadonlyArray<EditorWorkflow.NodeWidget>>>,
  node: string
): ReadonlyArray<readonly [name: string, value: unknown, control: string | null]> =>
  Array.map(
    Option.getOrElse(Record.get(found, node), () => []),
    ({ control, name, value }) => [name, Option.getOrNull(value), Option.getOrNull(control)]
  )

describe("EditorWorkflow.widgets", () => {
  it.effect("lists each node's widgets in the editor's order, those the editor adds among them", () =>
    Effect.gen(function* () {
      const found = yield* EditorWorkflow.widgets(yield* EditorWorkflow.decode(txt2imgEditor), yield* specs)
      assert.deepStrictEqual(shownOn(found, "3"), [
        ["seed", 156680208700286, "randomize"],
        ["control_after_generate", "randomize", null],
        ["steps", 20, null],
        ["cfg", 8, null],
        ["sampler_name", "euler", null],
        ["scheduler", "normal", null],
        ["denoise", 1, null]
      ])
      const photo = yield* EditorWorkflow.widgets(yield* EditorWorkflow.decode(subgraphEditor), yield* specs)
      assert.deepStrictEqual(shownOn(photo, "1"), [
        ["image", "cat.png", null],
        ["upload", "image", null]
      ])
    })
  )

  it.effect("starts a widget the save has no value for at its default", () =>
    Effect.gen(function* () {
      const editor = yield* EditorWorkflow.decode({
        nodes: [{ id: 1, type: "EmptyLatentImage", widgets_values: [640] }]
      })
      const { EmptyLatentImage: spec } = yield* specs
      assert.isDefined(spec)
      const found = yield* EditorWorkflow.widgets(editor, { EmptyLatentImage: spec })
      assert.deepStrictEqual(shownOn(found, "1"), [
        ["width", 640, null],
        ["height", 512, null],
        ["batch_size", 1, null]
      ])
    })
  )

  it.effect("starts a number without a default at zero, whatever its range is, and sends that", () =>
    Effect.gen(function* () {
      const Amounts = yield* classOf("Amounts", {
        required: { whole: ["INT", { min: -9, max: 9 }], part: ["FLOAT", { min: 0.5, max: 2 }] }
      })
      const editor = yield* EditorWorkflow.decode({ nodes: [{ id: 1, type: "Amounts" }] })
      assert.deepStrictEqual(shownOn(yield* EditorWorkflow.widgets(editor, { Amounts }), "1"), [
        ["whole", 0, null],
        ["part", 0, null]
      ])
      const api = yield* EditorWorkflow.toApi(editor, { Amounts })
      assert.deepStrictEqual(api["1"]?.inputs, { whole: 0, part: 0 })
    })
  )

  it.effect("gives the choice of a CustomCombo the options that its node has", () =>
    Effect.gen(function* () {
      const CustomCombo = yield* classOf("CustomCombo", { required: { choice: ["COMBO", { options: [] }] } })
      const inner = { id: 5, type: "CustomCombo", widgets_values: ["warm", 1, "cold", "warm", ""] }
      const editor = yield* EditorWorkflow.decode({
        nodes: [inner, { id: 1, type: "tones", widgets_values: ["cold"] }],
        definitions: {
          subgraphs: [
            {
              id: "tones",
              name: "Tones",
              inputs: [{ name: "tone", type: "COMBO" }],
              nodes: [{ ...inner, inputs: [{ name: "choice", type: "COMBO", widget: { name: "choice" }, link: 1 }] }],
              links: [{ id: 1, origin_id: -10, origin_slot: 0, target_id: 5, target_slot: 0, type: "COMBO" }]
            }
          ]
        }
      })
      const found = yield* EditorWorkflow.widgets(editor, { CustomCombo })
      const choices = Record.map(found, (widgets) =>
        Array.flatMap(widgets, ({ input, name }) =>
          Option.match(input, {
            onNone: () => [],
            onSome: ({ spec }) => (NodeSpec.InputSpec.guards.Combo(spec) ? [[name, spec.options]] : [])
          })
        )
      )
      assert.deepStrictEqual(choices, { "5": [["choice", ["cold", "warm"]]], "1": [["tone", ["cold", "warm"]]] })
    })
  )

  it.effect("shows on a subgraph instance the inner widgets its inputs feed, under the inputs' names", () =>
    Effect.gen(function* () {
      const found = yield* EditorWorkflow.widgets(yield* EditorWorkflow.decode(subgraphEditor), yield* specs)
      // The value saved on the instance, not the inner node's 2.
      assert.deepStrictEqual(shownOn(found, "2"), [["scale", 3, null]])
      const [scale] = Option.getOrElse(Record.get(found, "2"), () => [])
      assert.strictEqual(
        Option.getOrUndefined(Option.map(scale?.input ?? Option.none(), ({ name }) => name)),
        "scale_by"
      )
    })
  )

  // The editor gives each an input of its own as it opens the file.
  it.effect("shows the inner widgets that an older editor listed on the instance", () =>
    Effect.gen(function* () {
      const sampler = {
        id: "0ddba11a-0000-4000-8000-000000000001",
        name: "Sampler",
        inputs: [{ name: "seed", type: "INT" }],
        nodes: [
          {
            id: 7,
            type: "KSampler",
            inputs: [{ name: "seed", type: "INT", widget: { name: "seed" }, link: 1 }],
            widgets_values: [5, "increment", 20, 8, "euler", "normal", 1]
          }
        ],
        links: [{ id: 1, origin_id: -10, origin_slot: 0, target_id: 7, target_slot: 0, type: "INT" }]
      }
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          {
            id: 1,
            type: sampler.id,
            inputs: [{ name: "seed", type: "INT", widget: { name: "seed" }, link: null }],
            properties: {
              proxyWidgets: [
                ["7", "seed"],
                ["7", "steps"],
                ["99", "steps"]
              ]
            },
            widgets_values: [9]
          }
        ],
        definitions: { subgraphs: [sampler] }
      })
      const found = yield* EditorWorkflow.widgets(editor, yield* specs)
      // The seed is fed by the subgraph's input, so it is there once.
      assert.deepStrictEqual(shownOn(found, "1"), [
        ["seed", 9, "increment"],
        ["steps", 20, null]
      ])
    })
  )

  // Kling 4.0 has its seed in the option of a DynamicCombo. The editor
  // (ComfyUI_frontend 1.61.13) builds such a node with the option's control, and
  // makes another as it opens it, before the next input. It saves them under
  // these two names.
  it.effect("shows both controls of a seed that a DynamicCombo's option adds, each with its own value", () =>
    Effect.gen(function* () {
      const Video = yield* classOf("Video", {
        required: {
          model: [
            "COMFY_DYNAMICCOMBO_V3",
            {
              options: [
                {
                  key: "v4",
                  inputs: { required: { seed: ["INT", { default: 0, control_after_generate: true }] } }
                }
              ]
            }
          ],
          watermark: ["BOOLEAN", { default: false }]
        }
      })
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          {
            id: 1,
            type: "Video",
            widgets_values: ["v4", 42, "increment", "fixed", true],
            widgets_values_named: {
              model: "v4",
              "model.seed": 42,
              "control_after_generate#1": "increment",
              control_after_generate: "fixed",
              watermark: true
            }
          },
          { id: 2, type: "Video", widgets_values: ["v4", 42, "increment", "fixed", true] }
        ]
      })
      const found = yield* EditorWorkflow.widgets(editor, { Video })
      for (const node of ["1", "2"]) {
        assert.deepStrictEqual(shownOn(found, node), [
          ["model", "v4", null],
          ["model.seed", 42, "increment"],
          ["control_after_generate", "increment", null],
          ["control_after_generate", "fixed", null],
          ["watermark", true, null]
        ])
      }
    })
  )

  // What the editor (ComfyUI_frontend 1.61.13) saved for a node of each of these
  // classes that it had opened, in the order of the widgets.
  it.effect("tells the controls of one node apart by the numbers that the editor gives them", () =>
    Effect.gen(function* () {
      const seed = ["INT", { default: 0, min: 0, max: 1000, control_after_generate: true }]
      const style = [["x", "y"], { control_after_generate: true }]
      const steps = ["INT", { default: 3, min: 0, max: 1000 }]
      const box = { x: 0, y: 0, width: 512, height: 512 }
      const rows = ["COMFY_DYNAMICGROUP_V3", { template: { required: { seed, steps } }, min: 1, max: 3 }]
      const cases: ReadonlyArray<
        readonly [required: Readonly<Record<string, unknown>>, values: Readonly<Record<string, unknown>>]
      > = [
        [
          { one: seed, two: seed },
          { one: 10, control_after_generate: "fixed", two: 20, "control_after_generate#1": "increment" }
        ],
        [
          { model: choice({ a: { seed } }), last: seed },
          {
            model: "a",
            "model.seed": 10,
            "control_after_generate#2": "fixed",
            control_after_generate: "increment",
            last: 20,
            "control_after_generate#1": "decrement"
          }
        ],
        [
          { one: choice({ a: { seed } }), two: choice({ a: { seed } }), steps },
          {
            one: "a",
            "one.seed": 10,
            "control_after_generate#2": "fixed",
            control_after_generate: "increment",
            two: "a",
            "two.seed": 20,
            "control_after_generate#3": "decrement",
            "control_after_generate#1": "increment-wrap",
            steps: 31
          }
        ],
        [
          { model: choice({ a: { box: ["BOUNDING_BOX", { default: box }] } }), steps },
          {
            model: "a",
            "model.box": { ...box, width: 256 },
            "x#1": 0,
            "y#1": 0,
            "width#1": 256,
            "height#1": 512,
            x: 1,
            y: 2,
            width: 3,
            height: 4,
            steps: 11
          }
        ],
        [
          { model: choice({ a: { style } }), steps },
          {
            model: "a",
            "model.style": "x",
            "control_after_generate#1": "fixed",
            "control_filter_list#1": "",
            control_after_generate: "increment",
            control_filter_list: "x",
            steps: 21
          }
        ],
        [
          { rows, steps },
          { rows: 1, "rows.0.seed": 10, "rows.0.seed.0": "fixed", "rows.0.steps": 11, steps: 12 }
        ]
      ]
      for (const [required, values] of cases) {
        const Custom = yield* classOf("Custom", { required })
        const node = { type: "Custom", widgets_values: Record.values(values) }
        const editor = yield* EditorWorkflow.decode({
          nodes: [
            { ...node, id: 1, widgets_values_named: values },
            { ...node, id: 2 }
          ]
        })
        const found = yield* EditorWorkflow.widgets(editor, { Custom })
        const byName = Array.map(Record.toEntries(values), ([name, value]) => [
          name === "rows.0.seed.0" ? "control_after_generate" : String.replace(name, /#[0-9]$/, ""),
          value
        ])
        for (const id of ["1", "2"]) {
          assert.deepStrictEqual(
            Array.map(shownOn(found, id), ([name, value]) => [name, value]),
            byName
          )
        }
      }
    })
  )

  it.effect("takes the label someone gave a widget from the input beside it", () =>
    Effect.gen(function* () {
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          {
            id: 1,
            type: "EmptyLatentImage",
            inputs: [{ name: "width", type: "INT", label: "How wide", widget: { name: "width" }, link: null }],
            widgets_values: [640, 480, 1]
          }
        ]
      })
      const found = yield* EditorWorkflow.widgets(editor, yield* specs)
      const labels = Array.map(
        Option.getOrElse(Record.get(found, "1"), () => []),
        ({ label }) => Option.getOrNull(label)
      )
      assert.deepStrictEqual(labels, ["How wide", null, null])
    })
  )

  it.effect("leaves out a node whose widgets are not known, and the editor's own nodes", () =>
    Effect.gen(function* () {
      const editor = yield* EditorWorkflow.decode({
        nodes: [
          { id: 1, type: "NotInstalled", widgets_values: [1, 2] },
          { id: 2, type: "Note", widgets_values: ["a note"] },
          { id: 3, type: "PrimitiveNode", widgets_values: [1, "fixed"] },
          { id: 4, type: "EmptyLatentImage", widgets_values: [640, 480, 1] }
        ]
      })
      assert.deepStrictEqual(Record.keys(yield* EditorWorkflow.widgets(editor, yield* specs)), ["4"])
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
      EditorWorkflow.Problem.cases.UnknownNodeClass.make({ nodeId: "1", classType: "UpscaleModelLoader" }),
      "Node 1 is a UpscaleModelLoader, which this server does not have. Install the custom node that provides it, or remove node 1. If it is installed, ComfyUI's log says why it does not work."
    ],
    WidgetsMismatch: [
      EditorWorkflow.Problem.cases.WidgetsMismatch.make({
        nodeId: "2",
        classType: "EmptyLatentImage",
        expected: 3,
        actual: 2
      }),
      "Node 2 (EmptyLatentImage) saved 2 widget values where its class has 3. Open it in ComfyUI and save it again."
    ],
    QueueTimeValue: [
      EditorWorkflow.Problem.cases.QueueTimeValue.make({
        nodeId: "4",
        input: "filename_prefix",
        reason: "the editor fills in %date:…% patterns here when it queues; write the prefix it should send"
      }),
      "Node 4's filename_prefix: the editor fills in %date:…% patterns here when it queues; write the prefix it should send."
    ],
    Unresolved: [
      EditorWorkflow.Problem.cases.Unresolved.make({
        nodeId: "6",
        input: "images",
        reason: 'no SetNode is named "missing"'
      }),
      'Node 6\'s images: no SetNode is named "missing". Reconnect it in ComfyUI and save the workflow again.'
    ],
    EditorOnlyClass: [
      EditorWorkflow.Problem.cases.EditorOnlyClass.make({ nodeId: "3", classType: "Reroute" }),
      "Node 3 is a Reroute, the name of an editor-only class that replaces the server's in the editor and is never queued, so the editor cannot hold it."
    ],
    MalformedLink: [
      EditorWorkflow.Problem.cases.MalformedLink.make({ nodeId: "2", input: "image" }),
      'Node 2\'s image holds a list that is not a link, and ComfyUI reads every list as one. A link is the id of a node and the number of one of its outputs, such as ["4", 0].'
    ],
    MissingSource: [
      EditorWorkflow.Problem.cases.MissingSource.make({ nodeId: "2", input: "image", source: "7" }),
      "Node 2's image is linked to node 7, which this workflow does not have. Link it to a node that is there."
    ],
    MissingOutput: [
      EditorWorkflow.Problem.cases.MissingOutput.make({
        nodeId: "2",
        input: "image",
        source: "1",
        sourceClass: "LoadImage",
        slot: 4,
        outputs: 2
      }),
      "Node 2's image is linked to output 4 of node 1 (LoadImage), which has outputs 0 to 1. Link it to an output that is there."
    ],
    Loop: [
      EditorWorkflow.Problem.cases.Loop.make({ nodes: ["1", "2"] }),
      "Nodes 1, 2 feed each other in a loop, which ComfyUI cannot run. Remove one of the links."
    ],
    UnknownInput: [
      EditorWorkflow.Problem.cases.UnknownInput.make({ nodeId: "3", classType: "KSampler", input: "seeds" }),
      'Node 3 sets "seeds", which KSampler does not have in the editor, so the editor would not send it. Remove it, or update the node to the version that has it.'
    ],
    Unplaceable: [
      EditorWorkflow.Problem.cases.Unplaceable.make({
        nodeId: "2",
        input: "mask",
        reason: "it is a socket in the editor, which takes a link, not a value"
      }),
      "Node 2's mask: it is a socket in the editor, which takes a link, not a value."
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
