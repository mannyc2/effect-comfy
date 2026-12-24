import { WorkflowView } from "../../src/draw/index.ts"
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Match, Option, Record } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { EditorWorkflow } from "../../src/workflow/index.ts"
import { loraStack, nodeOf, specsOf, stackOf, viewOf, written } from "./samples.ts"

// Widgets as [label, how each is drawn, what it shows].
const shown = (
  widgets: ReadonlyArray<WorkflowView.Widget>
): ReadonlyArray<readonly [label: string, kind: string, value: string | boolean]> =>
  Array.map(widgets, ({ kind, label }) =>
    Match.value(kind).pipe(
      Match.tag("Number", (number) => [label, "number", written(number)] as const),
      Match.tag("Slider", (number) => [label, "slider", written(number)] as const),
      Match.tag("Choice", ({ text }) => [label, "choice", text] as const),
      Match.tag("Control", ({ mode }) => [label, "control", mode] as const),
      Match.tag("Toggle", ({ on }) => [label, "toggle", on] as const),
      Match.tag("TextBox", ({ text }) => [label, "text box", text] as const),
      Match.orElse(() => [label, "another", ""] as const)
    )
  )

// What the group of rows of a LoRA stack shows.
const rowsOf = Effect.fnUntraced(function* (file: unknown) {
  const { widgets } = yield* nodeOf(yield* viewOf(file, loraStack), "1")
  assert.deepStrictEqual(
    Array.map(widgets, ({ label, name }) => [name, label]),
    [["loras", "LoRA"]]
  )
  return Array.flatMap(widgets, ({ kind }) =>
    WorkflowView.WidgetKind.$is("Rows")(kind) ? Array.fromIterable(kind.widgets) : []
  )
})

const kindsOf = (nodes: ReadonlyArray<WorkflowView.Node>): ReadonlyArray<ReadonlyArray<WorkflowView.WidgetKind>> =>
  Array.map(nodes, ({ widgets }) => Array.map(widgets, ({ kind }) => kind))

// A node that saves a picture from link 5.
const saving = (id: number) => ({ id, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 5 }] })

describe("WorkflowView.make", () => {
  it.effect("shows each widget with its label and the text the editor writes for its value", () =>
    Effect.gen(function* () {
      const sampler = yield* nodeOf(yield* viewOf(Samples.txt2imgEditor), "3")
      assert.strictEqual(sampler.title, "KSampler")
      assert.deepStrictEqual(sampler.position, { x: 863, y: 186 })
      assert.deepStrictEqual(sampler.size, Option.some({ x: 315, y: 262 }))
      assert.deepStrictEqual(shown(sampler.widgets), [
        ["seed", "number", "156680208700286"],
        ["control after generate", "control", "randomize"],
        ["steps", "number", "20"],
        // The digits its step asks for.
        ["cfg", "number", "8.0"],
        ["sampler_name", "choice", "euler"],
        ["scheduler", "choice", "normal"],
        ["denoise", "number", "1.00"]
      ])
      // The four that take a link come first, as the class declares them.
      assert.deepStrictEqual(
        Array.map(
          Array.filter(sampler.inputs, ({ widget }) => Option.isNone(widget)),
          ({ linked, name }) => [name, linked] as const
        ),
        [
          ["model", true],
          ["positive", true],
          ["negative", true],
          ["latent_image", true]
        ]
      )
    })
  )

  it.effect("shows a subgraph as one node with the widgets its inputs feed", () =>
    Effect.gen(function* () {
      const scale = yield* nodeOf(yield* viewOf(Samples.subgraphEditor), "2")
      assert.strictEqual(scale.kind, "Subgraph")
      assert.strictEqual(scale.title, "Scale")
      assert.deepStrictEqual(shown(scale.widgets), [["scale", "number", "3.00"]])
    })
  )

  // As the editor opens it, with a new id for the second node of one, and only
  // the link that its list of links has.
  it.effect("tells the nodes of one id apart, and which of them a link ends at", () =>
    Effect.gen(function* () {
      const { links, nodes } = yield* viewOf({
        last_node_id: 7,
        nodes: [{ id: 3, type: "LoadImage", outputs: [{ name: "IMAGE", type: "IMAGE" }] }, saving(3), saving(4)],
        links: [[5, 3, 0, 4, 0, "IMAGE"]]
      })
      assert.deepStrictEqual(
        Array.map(nodes, ({ id, inputs }) => [
          id,
          Array.map(
            Array.filter(inputs, ({ linked }) => linked),
            ({ name }) => name
          )
        ]),
        [
          ["3", []],
          ["8", []],
          ["4", ["images"]]
        ]
      )
      assert.deepStrictEqual(
        Array.map(links, ({ from, to }) => [from.nodeId, to.nodeId]),
        [["3", "4"]]
      )
    })
  )

  it.effect("ends a list that grows with an empty input, after the last linked or as many as its class asks for", () =>
    Effect.gen(function* () {
      const lists = specsOf(
        Record.map({ Batch: { min: 1 }, Join: { min: 0 }, Merge: { min: 2, max: 3 } }, (size, name) => ({
          name,
          input: {
            required: {
              images: [
                "COMFY_AUTOGROW_V3",
                { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", max: 50, ...size } }
              ]
            }
          },
          output: ["IMAGE"]
        }))
      )
      const labelsOf = (type: string, linked: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const inputs = Array.map(linked, (name, index) => ({
            name: `images.${name}`,
            type: "IMAGE",
            link: index + 1
          }))
          const links = Array.map(linked, (_, index) => [index + 1, 2, 0, 1, index, "IMAGE"])
          const node = yield* nodeOf(yield* viewOf({ nodes: [{ id: 1, type, inputs }], links }, lists), "1")
          return Array.map(node.inputs, ({ label }) => label)
        })
      assert.deepStrictEqual(yield* labelsOf("Join", []), ["images", "image0"])
      assert.deepStrictEqual(yield* labelsOf("Batch", []), ["images", "image0", "image1"])
      assert.deepStrictEqual(yield* labelsOf("Batch", ["image0"]), ["images", "image0", "image1"])
      assert.deepStrictEqual(yield* labelsOf("Batch", ["image1"]), ["images", "image0", "image1", "image2"])
      // It has no more than its class allows.
      assert.deepStrictEqual(yield* labelsOf("Merge", ["image2"]), ["images", "image0", "image1", "image2"])
    })
  )

  it.effect("puts the fields of a group of rows in one widget, each row's under a title", () =>
    Effect.gen(function* () {
      const { AddRow, RowTitle } = WorkflowView.WidgetKind
      const [title, name, strength, enabled, add] = yield* rowsOf(stackOf([["ink.safetensors", 0.85, true]]))
      // The class wants one row at least, and takes three.
      assert.deepStrictEqual([title?.label, title?.kind], ["LoRA #1", RowTitle({ removable: false })])
      assert.deepStrictEqual([add?.label, add?.kind], ["Add LoRA", AddRow({ enabled: true })])
      const fields = Array.getSomes(Array.map([name, strength, enabled], (field) => Option.fromUndefinedOr(field)))
      assert.deepStrictEqual(shown(fields), [
        ["lora_name", "choice", "ink.safetensors"],
        ["strength", "number", "0.85"],
        ["enabled", "toggle", true]
      ])
      const row = ["ink.safetensors", 1, true] as const
      const full = yield* rowsOf(stackOf([row, row, row]))
      assert.deepStrictEqual(
        Array.map(full, ({ label }) => label),
        [
          ...Array.flatMap(["LoRA #1", "LoRA #2", "LoRA #3"], (each) => [each, "lora_name", "strength", "enabled"]),
          "Add LoRA"
        ]
      )
      assert.deepStrictEqual(full[0]?.kind, RowTitle({ removable: true }))
      assert.deepStrictEqual(full[12]?.kind, AddRow({ enabled: false }))
      // One that was renamed keeps its whole name.
      const file = stackOf([row])
      const renamed = {
        nodes: Array.map(file.nodes, (node) => ({
          ...node,
          inputs: Array.map(node.inputs, (input) => ({ ...input, label: "LoRA #1 power" }))
        }))
      }
      assert.strictEqual((yield* rowsOf(renamed))[2]?.label, "LoRA #1 power")
    })
  )

  it.effect("tells what an empty text box says: what its class asks for, or else its input's whole name", () =>
    Effect.gen(function* () {
      const Prompts = {
        name: "Prompts",
        input: {
          required: {
            subject: ["STRING", { multiline: true, placeholder: "What to draw" }],
            mode: [
              "COMFY_DYNAMICCOMBO_V3",
              { options: [{ key: "two", inputs: { required: { negative: ["STRING", { multiline: true }] } } }] }
            ],
            blank: ["STRING", { multiline: true, placeholder: "" }]
          }
        },
        output: []
      }
      const node = { id: 1, type: "Prompts", widgets_values: ["", "two", "", ""] }
      const { widgets } = yield* nodeOf(yield* viewOf({ nodes: [node] }, specsOf({ Prompts })), "1")
      assert.deepStrictEqual(
        Array.flatMap(widgets, ({ kind, label }) =>
          WorkflowView.WidgetKind.$is("TextBox")(kind) ? [[label, kind.placeholder]] : []
        ),
        [
          ["subject", "What to draw"],
          ["negative", "mode.negative"],
          ["blank", "blank"]
        ]
      )
    })
  )

  it.effect("makes a partner node and a note yellow, unless the file gives them another color", () =>
    Effect.gen(function* () {
      const Partner = { name: "Partner", api_node: true, input: {}, output: [] }
      const Own = { name: "Own", api_node: false, input: {}, output: [] }
      const { nodes } = yield* viewOf(
        {
          nodes: [
            { id: 1, type: "Partner" },
            { id: 2, type: "Partner", color: "#232", bgcolor: "#353" },
            { id: 3, type: "Own" },
            { id: 4, type: "Note" }
          ]
        },
        specsOf({ Partner, Own })
      )
      const yellow = [Option.some("#432"), Option.some("#653")]
      assert.deepStrictEqual(
        Array.map(nodes, ({ background, color }) => [color, background]),
        [yellow, [Option.some("#232"), Option.some("#353")], [Option.none(), Option.none()], yellow]
      )
    })
  )

  it.effect("reads a note by the name of its text first, unless the editor is told not to", () =>
    Effect.gen(function* () {
      const note = { id: 1, widgets_values: ["by position"], widgets_values_named: { text: "by name" } }
      const file = { nodes: [{ ...note, type: "Note" }] }
      const text = Effect.map(viewOf(file), ({ nodes }) => shown(nodes[0]?.widgets ?? []))
      assert.deepStrictEqual(yield* text, [["text", "text box", "by name"]])
      assert.deepStrictEqual(yield* Effect.provideService(text, EditorWorkflow.NamedValuesRestore, false), [
        ["text", "text box", "by position"]
      ])
    })
  )

  it.effect("reads what the file says of how a node looks", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({
        nodes: [
          { id: 1, type: "VAEDecode", mode: 2, title: "Off" },
          { id: 2, type: "VAEDecode", mode: 4, color: "#232", bgcolor: "#353" },
          // A typed array, as older editors wrote a position.
          { id: 3, type: "VAEDecode", flags: { collapsed: true }, pos: { "0": 10, "1": 20 } }
        ],
        groups: [{ title: "Step 1", bounding: [0, 0, 400, 300], color: "#3f789e" }]
      })
      const [muted, bypassed, collapsed] = view.nodes
      assert.deepStrictEqual([muted?.mode, muted?.title], ["Muted", "Off"])
      assert.deepStrictEqual(
        [bypassed?.mode, bypassed?.title, bypassed?.color, bypassed?.background],
        ["Bypassed", "VAE Decode", Option.some("#232"), Option.some("#353")]
      )
      assert.deepStrictEqual([collapsed?.collapsed, collapsed?.position], [true, { x: 10, y: 20 }])
      assert.deepStrictEqual(view.groups, [
        {
          index: 0,
          title: "Step 1",
          box: { x: 0, y: 0, width: 400, height: 300 },
          color: Option.some("#3f789e"),
          pinned: false,
          faded: false
        }
      ])
    })
  )

  it.effect("reads which nodes and groups are pinned, and takes a color that nothing can read for none", () =>
    Effect.gen(function* () {
      const flags = { pinned: true }
      const view = yield* viewOf({
        nodes: [
          { id: 1, type: "VAEDecode", flags, color: "no color", bgcolor: "#353" },
          { id: 2, type: "VAEDecode", flags: { pinned: 1 } },
          { id: 3, type: "VAEDecode", flags: null }
        ],
        groups: [
          { title: "Fixed", bounding: [0, 0, 9, 9], color: "#a1309b", flags },
          { title: "Free", bounding: [0, 0, 9, 9], color: "no color", flags: {} },
          { bounding: [0, 0, 9, 9], color: null }
        ]
      })
      assert.deepStrictEqual(
        Array.map(view.nodes, ({ background, color, pinned }) => [pinned, color, background]),
        [
          [true, Option.none(), Option.some("#353")],
          [false, Option.none(), Option.none()],
          [false, Option.none(), Option.none()]
        ]
      )
      assert.deepStrictEqual(
        Array.map(view.groups, ({ color, pinned, title }) => [title, pinned, color]),
        [
          ["Fixed", true, Option.some("#a1309b")],
          ["Free", false, Option.none()],
          ["Group", false, Option.none()]
        ]
      )
    })
  )

  it.effect("leaves out a group or a dot that is damaged, and keeps the others", () =>
    Effect.gen(function* () {
      const damaged = [null, { title: "No box" }, { title: "Half a box", bounding: [0, 0] }]
      const view = yield* viewOf({
        nodes: [
          { id: 1, type: "LoadImage", outputs: [{ name: "IMAGE", type: "IMAGE", links: [5] }] },
          { id: 2, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 5 }] }
        ],
        links: [[5, 1, 0, 2, 0, "IMAGE"]],
        groups: [...damaged, { title: "Whole", bounding: [0, 0, 400, 300] }],
        extra: {
          reroutes: [
            { id: 1, pos: [100, 10], linkIds: [5] },
            { id: 9 },
            { id: 2, parentId: 1, pos: [200, 20], linkIds: [5] }
          ],
          linkExtensions: [{ id: 5 }, { id: 5, parentId: 2 }]
        }
      })
      // Its place is that in the file.
      assert.deepStrictEqual(
        Array.map(view.groups, ({ index, title }) => [index, title]),
        [[3, "Whole"]]
      )
      assert.deepStrictEqual(view.links[0]?.through, [
        { id: "1", x: 100, y: 10 },
        { id: "2", x: 200, y: 20 }
      ])
    })
  )

  it.effect("leads a link through its reroute dots, from the output to the input", () =>
    Effect.gen(function* () {
      const nodes = [
        { id: 1, type: "LoadImage", outputs: [{ name: "IMAGE", type: "IMAGE", links: [5] }] },
        { id: 2, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 5 }] }
      ]
      const dots = [
        { id: 1, parentId: null, pos: [100, 10], linkIds: [5] },
        { id: 2, parentId: 1, pos: [200, 20], linkIds: [5] }
      ]
      const through = [
        { id: "1", x: 100, y: 10 },
        { id: "2", x: 200, y: 20 }
      ]
      const older = yield* viewOf({
        nodes,
        links: [[5, 1, 0, 2, 0, "IMAGE"]],
        extra: { reroutes: dots, linkExtensions: [{ id: 5, parentId: 2 }] }
      })
      const newer = yield* viewOf({
        nodes,
        links: [{ id: 5, origin_id: 1, origin_slot: 0, target_id: 2, target_slot: 0, type: "IMAGE", parentId: 2 }],
        reroutes: dots
      })
      for (const { links } of [older, newer]) {
        assert.deepStrictEqual(links, [
          {
            id: "5",
            type: "IMAGE",
            from: { nodeId: "1", slot: 0 },
            to: { nodeId: "2", slot: 0 },
            through,
            bends: [],
            hidden: false,
            name: Option.none(),
            faded: false
          }
        ])
      }
    })
  )

  it.effect("tells which links are hidden, and the names they were given", () =>
    Effect.gen(function* () {
      const { links } = yield* viewOf({
        nodes: [
          { id: 1, type: "LoadImage", outputs: [{ name: "IMAGE", type: "IMAGE", links: [5, 6, 7] }] },
          { id: 2, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 5 }] },
          { id: 3, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 6 }] },
          { id: 4, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 7 }] }
        ],
        links: [
          [5, 1, 0, 2, 0, "IMAGE"],
          [6, 1, 0, 3, 0, "IMAGE"],
          [7, 1, 0, 4, 0, "IMAGE"]
        ],
        extra: {
          linkPresentation: {
            "5": { hidden: true, label: " " },
            "6": { hidden: true, label: "photo " },
            "7": { label: "x" }
          }
        }
      })
      assert.deepStrictEqual(
        Array.map(links, ({ hidden, id, name }) => [id, hidden, Option.getOrElse(name, () => "")]),
        [
          ["5", true, ""],
          ["6", true, "photo"],
          ["7", false, "x"]
        ]
      )
    })
  )

  it.effect("undoes the scale that editors before 1.42 saved a Nodes 2.0 workflow with", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({
        nodes: [{ id: 1, type: "VAEDecode", pos: [120, 240], size: [240, 60] }],
        extra: { workflowRendererVersion: "Vue" }
      })
      assert.deepStrictEqual(view.nodes[0]?.position, { x: 100, y: 200 })
      assert.deepStrictEqual(view.nodes[0]?.size, Option.some({ x: 200, y: 50 }))
    })
  )

  it.effect("guesses the widgets of a class without a definition from the values it saved, and names the class", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({
        nodes: [
          { id: 1, type: "SomeonesNode", widgets_values: ["euler", 7, true, "a cat\non a mat"] },
          { id: 2, type: "SomeonesNode" },
          { id: 3, type: "Note", widgets_values: ["read me"] },
          // Nothing is guessed of one that saved no value.
          { id: 4, type: "SomeoneElsesNode" }
        ]
      })
      assert.deepStrictEqual(view.guessed, ["SomeonesNode"])
      assert.deepStrictEqual(shown(view.nodes[0]?.widgets ?? []), [
        ["", "choice", "euler"],
        ["", "number", "7"],
        ["", "toggle", true],
        ["", "text box", "a cat\non a mat"]
      ])
    })
  )

  it.effect("tells which class saved other values than it has widgets for, and shows those it can", () =>
    Effect.gen(function* () {
      const Scripted = {
        name: "Scripted",
        python_module: "custom_nodes.scripted",
        input: { required: { steps: ["INT", { default: 20 }] } },
        output: []
      }
      // As a node whose own script draws a list of LoRAs saves them.
      const values = [30, {}, { type: "Header" }, { on: true, lora: "ink.safetensors", strength: 1 }, "", "fast"]
      const view = yield* viewOf(
        { nodes: [{ id: 1, type: "Scripted", widgets_values: values }] },
        specsOf({ Scripted })
      )
      assert.deepStrictEqual([view.guessed, view.unfit], [[], ["Scripted"]])
      assert.deepStrictEqual(shown(view.nodes[0]?.widgets ?? []), [
        ["", "number", "30"],
        ["", "choice", "fast"]
      ])
    })
  )
})

const save = (name: string) => ({
  name,
  input: { required: { filename_prefix: ["STRING", { default: "out" }] } },
  output: []
})

const videoSpecs = specsOf({
  LoadVideo: {
    name: "LoadVideo",
    input: { required: { file: ["COMBO", { options: ["clip.mp4"], video_upload: true }] } },
    output: ["VIDEO"]
  },
  SaveImage: save("SaveImage"),
  SaveVideo: save("SaveVideo"),
  VAEDecode: { name: "VAEDecode", input: {}, output: ["IMAGE"] },
  WebcamCapture: {
    name: "WebcamCapture",
    input: { required: { image: ["WEBCAM", {}], width: ["INT", { default: 0 }] } },
    output: ["IMAGE"]
  }
})

const videos = {
  nodes: [
    { id: 1, type: "SaveImage", widgets_values: ["out"] },
    { id: 2, type: "LoadVideo", widgets_values: ["clip.mp4", "image"] },
    { id: 3, type: "SaveVideo", widgets_values: ["film"] },
    { id: 4, type: "VAEDecode" },
    { id: 5, type: "WebcamCapture", widgets_values: ["", 640] }
  ]
}

// The start of a PNG of this size, which is all that is read of it.
const startOf = (width: number, height: number) =>
  Samples.png(
    Samples.pngChunk(
      "IHDR",
      Uint8Array.from([0, 0, width >> 8, width & 255, 0, 0, height >> 8, height & 255, 8, 2, 0, 0, 0])
    )
  )
const pictureOf = (width: number, height: number) => Option.getOrThrow(WorkflowView.picture(startOf(width, height)))

const onNodes = (picture: WorkflowView.Picture) => ({ "1": picture, "2": picture, "3": picture, "5": picture })

describe("WorkflowView.withPictures", () => {
  it("reads the kind and the size of a picture from its bytes", () => {
    const picture = pictureOf(640, 480)
    assert.deepStrictEqual([picture.mime, picture.width, picture.height], ["image/png", 640, 480])
    assert.match(picture.data, /^iVBOR/)
    assert.deepStrictEqual(WorkflowView.picture(new TextEncoder().encode("not a picture")), Option.none())
    // One of no size cannot be fitted into a node.
    assert.deepStrictEqual(WorkflowView.picture(startOf(0, 480)), Option.none())
  })

  it.effect("puts a picture below the widgets of a node, in place of the one before", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(videos, videoSpecs)
      const { Picture } = WorkflowView.WidgetKind
      const shownWith = (picture: WorkflowView.Picture) => [
        [Picture({ picture, video: false })],
        [Picture({ picture, video: true })],
        [Picture({ picture, video: true })],
        [],
        [Picture({ picture, video: false })]
      ]
      const [first, second] = [pictureOf(640, 480), pictureOf(320, 200)]
      const once = WorkflowView.withPictures(view, onNodes(first))
      const twice = WorkflowView.withPictures(once, onNodes(second))
      const before = kindsOf(view.nodes)
      for (const [nodes, added] of [
        [once.nodes, shownWith(first)],
        [twice.nodes, shownWith(second)]
      ] as const) {
        assert.deepStrictEqual(
          kindsOf(nodes),
          Array.zipWith(before, added, (own, more) => [...own, ...more])
        )
      }
      assert.strictEqual(once.nodes[3], view.nodes[3])
    })
  )
})
