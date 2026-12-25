import { NodeServices } from "@effect/platform-node"
import { Fonts, Look, type WorkflowView } from "../../src/draw/index.ts"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Record } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { loraStack, measure, nodeOf, specs, specsOf, stackOf, viewOf } from "./samples.ts"

const Env = Fonts.layer.pipe(Layer.provide(NodeServices.layer))

// A node in its place in a look, with every position from the top left of the
// node, its title bar included, as the editor measures them.
const placed = Effect.fnUntraced(function* (look: Look.Look, node: WorkflowView.Node) {
  const { box, inputs, outputs, widgets } = look.painter.arrange(node, yield* measure)
  // The sockets that are drawn, by name.
  const within = (
    slots: ReadonlyArray<WorkflowView.Slot>,
    points: ReadonlyArray<Option.Option<WorkflowView.Point>>
  ): Readonly<Record<string, readonly [x: number, y: number]>> =>
    Record.getSomes(
      Record.fromEntries(
        Array.zipWith(slots, points, ({ name }, at) => [
          name,
          Option.map(at, ({ x, y }): readonly [number, number] => [x - box.x, y - box.y])
        ])
      )
    )
  return {
    box,
    inputs: within(node.inputs, inputs),
    outputs: within(node.outputs, outputs),
    widgets: Array.map(widgets, (each) => [each.widget.name, each.box.y - box.y, each.box.height] as const)
  }
})

const placedIn = Effect.fnUntraced(function* (look: Look.Look, file: unknown, id: string, classes = specs) {
  return yield* placed(look, yield* nodeOf(yield* viewOf(file, classes), id))
})

// How wide Nodes 2.0 makes a collapsed KSampler.
const collapsedWidth = (more: object) =>
  Effect.map(
    placedIn(Look.nodes2, { nodes: [{ id: 1, type: "KSampler", flags: { collapsed: true }, ...more }] }, "1"),
    ({ box }) => box.width
  )

// The numbers are those of a KSampler of this size in the editor of ComfyUI
// 0.48.0 (ComfyUI_frontend 1.61.13), read while it ran.
layer(Env)("the looks", (it) => {
  it.effect("the classic one puts a KSampler's parts where the editor does", () =>
    Effect.gen(function* () {
      const { box, inputs, outputs, widgets } = yield* placedIn(Look.classic, Samples.txt2imgEditor, "3")
      assert.deepStrictEqual(box, { x: 863, y: 156, width: 315, height: 292 })
      assert.deepStrictEqual(inputs, {
        model: [10, 44],
        positive: [10, 64],
        negative: [10, 84],
        latent_image: [10, 104]
      })
      // An input with a widget has its dot beside it, once a link feeds it.
      const node = yield* nodeOf(yield* viewOf(Samples.txt2imgEditor), "3")
      const linked = Array.map(node.inputs, (slot) => ({ ...slot, linked: true }))
      const fed = yield* placed(Look.classic, { ...node, inputs: linked })
      assert.deepStrictEqual(fed.inputs, {
        ...inputs,
        seed: [10, 126],
        steps: [10, 174],
        cfg: [10, 198],
        sampler_name: [10, 222],
        scheduler: [10, 246],
        denoise: [10, 270]
      })
      assert.deepStrictEqual(outputs, { LATENT: [306, 44] })
      assert.deepStrictEqual(widgets, [
        ["seed", 116, 24],
        ["control_after_generate", 140, 24],
        ["steps", 164, 24],
        ["cfg", 188, 24],
        ["sampler_name", 212, 24],
        ["scheduler", 236, 24],
        ["denoise", 260, 24]
      ])
    })
  )

  it.effect("Nodes 2.0 puts them where it does, with the control as a button on the seed", () =>
    Effect.gen(function* () {
      const { box, inputs, outputs, widgets } = yield* placedIn(Look.nodes2, Samples.txt2imgEditor, "3")
      assert.deepStrictEqual(box, { x: 863, y: 156, width: 315, height: 292 })
      // It shows the dot of an input with a widget only once a link feeds it.
      assert.deepStrictEqual(inputs, {
        model: [0, 42],
        positive: [0, 62],
        negative: [0, 82],
        latent_image: [0, 102]
      })
      assert.deepStrictEqual(outputs, { LATENT: [315, 42] })
      assert.deepStrictEqual(widgets, [
        ["seed", 116, 24],
        ["steps", 144, 24],
        ["cfg", 172, 24],
        ["sampler_name", 200, 24],
        ["scheduler", 228, 24],
        ["denoise", 256, 24]
      ])
    })
  )

  // As measured in the editor.
  it.effect("Nodes 2.0 gives each field of a group of rows a line of its own, under the title of its row", () =>
    Effect.gen(function* () {
      const file = stackOf([
        ["ink.safetensors", 0.85, true],
        ["film_grain.safetensors", 1, false],
        ["ink.safetensors", -0.5, true]
      ])
      const { box, inputs, widgets } = yield* placedIn(Look.nodes2, file, "1", loraStack)
      assert.strictEqual(box.height, 450)
      // The strength that a link feeds is a socket, closer to its neighbours.
      assert.deepStrictEqual(inputs, { model: [0, 42], "loras.1.strength": [0, 232] })
      assert.deepStrictEqual(widgets, [
        ["loras.0", 56, 24],
        ["loras.0.lora_name", 84, 24],
        ["loras.0.strength", 112, 24],
        ["loras.0.enabled", 140, 24],
        ["loras.1", 168, 24],
        ["loras.1.lora_name", 196, 24],
        ["loras.1.enabled", 244, 24],
        ["loras.2", 272, 24],
        ["loras.2.lora_name", 300, 24],
        ["loras.2.strength", 328, 24],
        ["loras.2.enabled", 356, 24],
        ["loras.$add", 384, 24]
      ])
    })
  )

  it.effect("the classic one has one line for all of them, where the links to its fields end", () =>
    Effect.gen(function* () {
      const row = ["ink.safetensors", 1, true] as const
      const { box, inputs, widgets } = yield* placedIn(Look.classic, stackOf([row, row]), "1", loraStack)
      assert.strictEqual(box.height, 450)
      assert.deepStrictEqual(widgets, [["loras", 56, 24]])
      assert.deepStrictEqual(inputs["model"], [10, 44])
      assert.deepStrictEqual(inputs["loras.1.strength"], [10, 66])
    })
  )

  it.effect("Nodes 2.0 puts the colors of a palette on as many lines as they need", () =>
    Effect.gen(function* () {
      const Paint = { name: "Paint", input: { required: { color_palette: ["COLORS", {}] } }, output: [] }
      const heightOf = (width: number, colors: number) =>
        Effect.gen(function* () {
          const palette = Array.map(Array.range(1, colors), () => "#0a1628")
          const file = { nodes: [{ id: 1, type: "Paint", size: [width, 200], widgets_values: [palette] }] }
          const { widgets } = yield* placedIn(Look.nodes2, file, "1", specsOf({ Paint }))
          return Array.map(widgets, ([, , height]) => height)
        })
      assert.deepStrictEqual(yield* heightOf(400, 4), [32])
      assert.deepStrictEqual(yield* heightOf(400, 16), [44])
      assert.deepStrictEqual(yield* heightOf(300, 4), [32])
      assert.deepStrictEqual(yield* heightOf(300, 9), [44])
      assert.deepStrictEqual(yield* heightOf(300, 11), [68])
    })
  )

  it.effect("both make a node that has yet to save its video as high as its widgets", () =>
    Effect.gen(function* () {
      const SaveVideo = {
        name: "SaveVideo",
        input: { required: { video: ["VIDEO", {}], filename_prefix: ["STRING", { default: "video/ComfyUI" }] } },
        output: []
      }
      const file = { nodes: [{ id: 1, type: "SaveVideo", size: [300, 120], widgets_values: ["film"] }] }
      for (const look of [Look.classic, Look.nodes2]) {
        const { box } = yield* placedIn(look, file, "1", specsOf({ SaveVideo }))
        assert.strictEqual(box.height, 150)
      }
    })
  )

  it.effect("both give a node without a size the room its parts need", () =>
    Effect.gen(function* () {
      for (const look of [Look.classic, Look.nodes2]) {
        const { box, widgets } = yield* placedIn(look, Samples.txt2imgEditor, "5")
        assert.isAtLeast(box.width, 150)
        assert.isTrue(Array.every(widgets, ([, top, height]) => top >= 30 && top + height <= box.height))
      }
    })
  )

  // 201 and 129 wide in the editor, whose letters are whole pixels wide there.
  it.effect("Nodes 2.0 makes a collapsed node as wide as its title and what it says of its mode", () =>
    Effect.gen(function* () {
      assert.closeTo(yield* collapsedWidth({ mode: 4 }), 201, 2)
      assert.closeTo(yield* collapsedWidth({}), 116, 2)
      assert.strictEqual(yield* collapsedWidth({ mode: 4, title: "The sampler that finishes the picture" }), 225)
    })
  )

  it.effect("both end every link of a collapsed node at the middle of its side", () =>
    Effect.gen(function* () {
      const file = {
        nodes: [
          {
            id: 1,
            type: "KSampler",
            pos: [0, 30],
            flags: { collapsed: true },
            inputs: [
              { name: "model", type: "MODEL", link: 1 },
              { name: "positive", type: "CONDITIONING", link: 2 }
            ],
            outputs: [{ name: "LATENT", type: "LATENT", links: [3] }]
          }
        ],
        links: [
          [1, 2, 0, 1, 0, "MODEL"],
          [2, 2, 1, 1, 1, "CONDITIONING"],
          [3, 1, 0, 2, 0, "LATENT"]
        ]
      }
      for (const look of [Look.classic, Look.nodes2]) {
        const { box, inputs, outputs, widgets } = yield* placedIn(look, file, "1")
        assert.deepStrictEqual(
          [inputs["model"], inputs["positive"]],
          [
            [0, box.height / 2],
            [0, box.height / 2]
          ]
        )
        assert.deepStrictEqual(outputs, { LATENT: [box.width, box.height / 2] })
        assert.deepStrictEqual(widgets, [])
      }
    })
  )
})
