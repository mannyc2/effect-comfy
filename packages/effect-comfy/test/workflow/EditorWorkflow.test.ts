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
const specs = Schema.decodeUnknownEffect(Schema.Record(Schema.String, NodeSpec.NodeDefinition))(objectInfo).pipe(
  Effect.map(NodeSpec.fromObjectInfo),
  Effect.orDie
)

const decodeApi = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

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

describe("EditorWorkflow.toApi", () => {
  it.effect("converts the default workflow as Export (API) does", () =>
    Effect.gen(function* () {
      const api = yield* convert(txt2imgEditor)
      const expected = yield* Effect.orDie(decodeApi(txt2img))
      const withoutMeta = Record.map(({ class_type, inputs }: ApiWorkflow.ApiNode) => ({ class_type, inputs }))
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

  it.effect("expands subgraphs inside subgraphs, joining instance ids", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* convert(nestedEditor), nestedApi)
      const editor = yield* EditorWorkflow.decode(nestedEditor)
      assert.deepStrictEqual(EditorWorkflow.classTypes(editor), ["LoadImage", "SaveImage", "ImageScaleBy"])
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

  it.effect("reports every problem at once", () =>
    Effect.gen(function* () {
      const problems = yield* problemsOf({
        nodes: [
          { id: 1, type: "UpscaleModelLoader", widgets_values: ["4x.pth"] },
          { id: 2, type: "EmptyLatentImage", widgets_values: [512, 512] },
          { id: 3, type: "CLIPTextEncode", widgets_values: ["a {cat|dog} in a hat"] },
          { id: 4, type: "SaveImage", widgets_values: ["%date:yyyy-MM-dd%/img"] },
          { id: 5, type: "GetNode", widgets_values: ["missing"] },
          { id: 6, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 1 }], widgets_values: ["x"] }
        ],
        links: [[1, 5, 0, 6, 0, "IMAGE"]]
      })
      assert.deepStrictEqual(Array.map(problems, EditorWorkflow.describeProblem), [
        "Node 1 is a UpscaleModelLoader, which this server does not have. Install the custom node that provides it, or remove node 1.",
        "Node 2 (EmptyLatentImage) saved 2 widget values where its class has 3. Open it in ComfyUI and save it again.",
        "Node 3's text: the editor picks one of each {a|b} and drops comments here when it queues; write the text it should send.",
        "Node 4's filename_prefix: the editor fills in %…% patterns here when it queues; write the prefix it should send.",
        'Node 6\'s images: no SetNode is named "missing". Reconnect it in ComfyUI and save the workflow again.'
      ])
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
