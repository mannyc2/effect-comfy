import { Frame, Look, Theme, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import type * as Scene from "@effect-diagram/scene/Scene"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Predicate, Record, String } from "effect"
import { drawn, Env, linesOf, type specs, specsOf, strengths, textsOf, viewOf } from "./samples.ts"

interface Shown extends WorkflowImage.Options {
  readonly classes?: typeof specs
  readonly pictures?: Readonly<Record<string, WorkflowView.Picture>>
}

const shownIn = Effect.fnUntraced(function* (file: unknown, { classes, pictures = {}, ...options }: Shown) {
  return yield* drawn(WorkflowView.withPictures(yield* viewOf(file, classes), pictures), options)
})

// Each text, with where it is and which end of it is there.
const placesOf = (marks: ReadonlyArray<Scene.Mark>): ReadonlyArray<readonly [text: string, x: number, end: string]> =>
  Array.flatMap(marks, (mark) =>
    Predicate.isTagged(mark, "Text") ? [[Array.join(mark.lines, "\n"), mark.x, mark.anchor] as const] : []
  )

// The boxes of a palette, by what fills them and how wide each is inside its line.
const boxesOf = (marks: ReadonlyArray<Scene.Mark>): ReadonlyArray<readonly [fill: string | undefined, width: number]> =>
  Array.flatMap(marks, (mark) =>
    Predicate.isTagged(mark, "Rect") && mark.paint?.stroke === "#55565e" ? [[mark.paint.fill, mark.width] as const] : []
  )

// One node with a single numeric input configured by `settings`.
const dialView = (type: "INT" | "FLOAT", settings: object, value: number) => {
  const Dial = { name: "Dial", input: { required: { amount: [type, settings] } }, output: [] }
  return viewOf({ nodes: [{ id: 1, type: "Dial", size: [300, 80], widgets_values: [value] }] }, specsOf({ Dial }))
}

// The texts of a node with one number, which a class asks for in this way.
const numberIn = (look: Look.Look, type: "INT" | "FLOAT", settings: object, value: number) =>
  Effect.gen(function* () {
    const [, ...texts] = linesOf(yield* drawn(yield* dialView(type, settings, value), { look }))
    return texts
  })

// The slider of a number that goes from red to blue in the middle half of its range.
const sliderAt = Effect.fnUntraced(function* (value: number) {
  const stops = [
    { offset: 0.25, color: [255, 0, 0] },
    { offset: 0.75, color: [0, 0, 255] }
  ]
  const settings = { min: 0, max: 1, step: 0.1, display: "gradientslider", gradient_stops: stops }
  const view = yield* dialView("FLOAT", settings, value)
  const { defs, marks } = yield* WorkflowImage.scene(view, { frame: Frame.none, look: Look.nodes2 })
  const lines = Array.flatMap(marks, (mark) => {
    const fill = Record.get(defs?.fills ?? {}, mark.paint?.fill ?? "")
    return Predicate.isTagged(mark, "Rect") && Option.isSome(fill) && Predicate.isTagged(fill.value, "LinearGradient")
      ? [{ line: mark, stops: fill.value.stops }]
      : []
  })
  const { line, stops: colors } = Option.getOrThrow(Array.head(lines))
  const dots = Array.flatMap(marks, (mark) => (Predicate.isTagged(mark, "Ellipse") ? [mark] : []))
  const dot = Option.getOrThrow(Array.last(dots))
  // How far along the way that is left to it, 8 from each end.
  return { colors, color: dot.paint?.fill, share: (dot.cx - line.x - 8) / (line.width - 16) }
})

layer(Env)("a number", (it) => {
  it.effect("has its thousands set apart only beside a slider of Nodes 2.0", () =>
    Effect.gen(function* () {
      const range = { min: 0, max: 20_000, step: 0.01 }
      const slider = { ...range, display: "slider" }
      assert.deepStrictEqual(yield* numberIn(Look.classic, "FLOAT", range, 12_345.678), ["amount", "12345.68"])
      assert.deepStrictEqual(yield* numberIn(Look.nodes2, "FLOAT", range, 12_345.678), ["amount", "12345.68"])
      assert.deepStrictEqual(yield* numberIn(Look.classic, "FLOAT", slider, 12_345.678), ["amount  12345.68"])
      assert.deepStrictEqual(yield* numberIn(Look.nodes2, "FLOAT", slider, 12_345.678), ["amount", "12,345.68"])
      assert.deepStrictEqual(yield* numberIn(Look.nodes2, "INT", {}, 1_125_899_906_842_624), [
        "amount",
        "1125899906842624"
      ])
    })
  )

  it.effect("is on a line of its colors in Nodes 2.0, under a dot of the color where it is", () =>
    Effect.gen(function* () {
      const colors = [
        { offset: 0.25, color: "#ff0000" },
        { offset: 0.75, color: "#0000ff" }
      ]
      for (const [value, color] of [
        [0, "#ff0000"],
        [0.25, "#ff0000"],
        [0.5, "#800080"],
        [0.75, "#0000ff"],
        [1, "#0000ff"]
      ] as const) {
        const { share, ...drawing } = yield* sliderAt(value)
        assert.closeTo(share, value, 1e-9)
        assert.deepStrictEqual(drawing, { colors, color })
      }
    })
  )
})

// The player of a node of this height in the classic look: its color, its top and its height.
const playerIn = Effect.fnUntraced(function* (height: number, theme = Theme.dark) {
  const LoadAudio = {
    name: "LoadAudio",
    input: { required: { audio: ["COMBO", { options: ["a.mp3"], audio_upload: true }] } },
    output: ["AUDIO"]
  }
  const file = { nodes: [{ id: 1, type: "LoadAudio", size: [300, height], widgets_values: ["a.mp3", "audio"] }] }
  const marks = yield* shownIn(file, { classes: specsOf({ LoadAudio }), look: Look.classic, theme })
  return Array.flatMap(marks, (mark) =>
    Predicate.isTagged(mark, "Rect") && (mark.paint?.fill === "#3a3a3a" || mark.paint?.fill === "#f1f3f4")
      ? [[mark.paint.fill, mark.y, mark.height]]
      : []
  )
})

layer(Env)("a widget", (it) => {
  // The editor knows which input of its own loaders has a model.
  it.effect("calls a model by its file alone in Nodes 2.0, on the node that loads it", () =>
    Effect.gen(function* () {
      const list = ["COMBO", { options: ["a", "b"] }]
      const classes = specsOf({
        VAELoader: { name: "VAELoader", input: { required: { vae_name: list } }, output: ["VAE"] },
        Other: { name: "Other", input: { required: { vae_name: list } }, output: ["VAE"] }
      })
      const nameOn = (look: Look.Look, type: string, name: string) =>
        Effect.gen(function* () {
          const file = { nodes: [{ id: 1, type, size: [600, 80], widgets_values: [name] }] }
          return Option.getOrThrow(Array.last(placesOf(yield* shownIn(file, { classes, look }))))[0]
        })
      for (const [file, name] of [
        ["flux/ae.safetensors", "ae"],
        ["flux\\old\\ae.SAFETENSORS", "ae"],
        ["ae.sft", "ae"],
        ["sd15/v1.5.ckpt", "v1.5.ckpt"],
        [".sft", ".sft"]
      ] as const) {
        assert.strictEqual(yield* nameOn(Look.nodes2, "VAELoader", file), name)
        assert.strictEqual(yield* nameOn(Look.classic, "VAELoader", file), file)
        assert.strictEqual(yield* nameOn(Look.nodes2, "Other", file), file)
      }
      const subgraph = {
        id: "loads",
        inputs: [{ name: "vae", type: "COMBO" }],
        nodes: [
          {
            id: 5,
            type: "VAELoader",
            inputs: [{ name: "vae_name", type: "COMBO", widget: { name: "vae_name" }, link: 1 }],
            widgets_values: ["flux/ae.safetensors"]
          }
        ],
        links: [{ id: 1, origin_id: -10, origin_slot: 0, target_id: 5, target_slot: 0, type: "COMBO" }]
      }
      const outside = yield* shownIn(
        { nodes: [{ id: 1, type: "loads", size: [600, 80] }], definitions: { subgraphs: [subgraph] } },
        { classes, look: Look.nodes2 }
      )
      assert.include(
        Array.map(placesOf(outside), ([text]) => text),
        "flux/ae.safetensors"
      )
    })
  )

  it.effect("has a color for any number", () =>
    Effect.gen(function* () {
      const Paint = { name: "Paint", input: { required: { back: ["INT", { display: "color" }] } }, output: [] }
      for (const [number, color] of [
        [16_746_547, "#ff8833"],
        [1.6, "#000002"],
        [-5, "#000000"],
        [1e12, "#ffffff"],
        ["red", "red"],
        [null, "#000000"]
      ] as const) {
        const view = yield* viewOf({ nodes: [{ id: 1, type: "Paint", widgets_values: [number] }] }, specsOf({ Paint }))
        assert.deepStrictEqual(
          Array.map(view.nodes[0]?.widgets ?? [], ({ kind }) => kind),
          [WorkflowView.WidgetKind.Color({ color, alpha: false })]
        )
      }
    })
  )

  // As the editor's own script rounds: to the nearest, and to the even one of two.
  it.effect("tells the size in pixels that a ratio comes to, and none for one of no size", () =>
    Effect.gen(function* () {
      const Size = {
        name: "Size",
        input: {
          required: {
            aspect_ratio: ["STRING", {}],
            megapixels: ["FLOAT", { min: 0, max: 16, step: 0.01 }],
            multiple: ["INT", { min: 1, max: 128 }],
            preview: ["RESOLUTION_PREVIEW", {}]
          }
        },
        output: []
      }
      const sizeOf = (...values: ReadonlyArray<unknown>) =>
        Effect.gen(function* () {
          const view = yield* viewOf({ nodes: [{ id: 1, type: "Size", widgets_values: values }] }, specsOf({ Size }))
          return Array.flatMap(view.nodes[0]?.widgets ?? [], ({ kind }) =>
            WorkflowView.WidgetKind.$is("Resolution")(kind) ? [Option.getOrNull(kind.size)] : []
          )
        })
      assert.deepStrictEqual(yield* sizeOf("1:1", 1, 64), [{ x: 1024, y: 1024 }])
      assert.deepStrictEqual(yield* sizeOf("16:9 (Widescreen)", 1, 8), [{ x: 1368, y: 768 }])
      assert.deepStrictEqual(yield* sizeOf(" 1:1", 1, 64), [null])
      assert.deepStrictEqual(yield* sizeOf("2.39:1 (Cinema)", 1, 8), [{ x: 1584, y: 664 }])
      // 1024 is 2.5 times 409.6, which comes to the even one of 2 and 3 times.
      assert.deepStrictEqual(yield* sizeOf("1:1", 1, 409.6), [{ x: 819.2, y: 819.2 }])
      for (const values of [
        ["0:1", 1, 8],
        ["1:1", 0, 8],
        ["1:1", 1, 0],
        ["wide", 1, 8],
        ["1:1", 0.000001, 128]
      ]) {
        assert.deepStrictEqual(yield* sizeOf(...values), [null])
      }
    })
  )

  it.effect("shows a color in Nodes 2.0 with how solid it is, which a number cannot say", () =>
    Effect.gen(function* () {
      const Paint = {
        name: "Paint",
        input: { required: { color: ["COLOR", { default: "#ffffff" }], back: ["INT", { display: "color" }] } },
        output: []
      }
      const colorsOf = (color: string, back: number) =>
        Effect.gen(function* () {
          const file = { nodes: [{ id: 1, type: "Paint", widgets_values: [color, back] }] }
          const marks = yield* shownIn(file, { classes: specsOf({ Paint }), look: Look.nodes2 })
          return Array.map(placesOf(marks), ([text]) => text)
        })
      assert.deepStrictEqual(yield* colorsOf("#FFFFFF", 0), ["Paint", "color", "#ffffff100%", "back", "#000000"])
      assert.deepStrictEqual(yield* colorsOf("#ff000080", 16746547), [
        "Paint",
        "color",
        "#ff000050%",
        "back",
        "#ff8833"
      ])
    })
  )

  it.effect("says what an empty text box is for in the classic look, fainter than a text", () =>
    Effect.gen(function* () {
      const Jot = {
        name: "Jot",
        input: { required: { text: ["STRING", { multiline: true, placeholder: "What to paint" }] } },
        output: []
      }
      const boxIn = (look: Look.Look, text: string) =>
        Effect.gen(function* () {
          const file = { nodes: [{ id: 1, type: "Jot", size: [300, 200], widgets_values: [text] }] }
          const view = yield* viewOf(file, specsOf({ Jot }))
          const { groups = [], marks } = yield* WorkflowImage.scene(view, { frame: Frame.none, look })
          return {
            texts: Array.map(placesOf(marks), ([line]) => line),
            faint: Array.some(groups, ({ opacity }) => opacity === 0.5)
          }
        })
      assert.deepStrictEqual(yield* boxIn(Look.classic, ""), { texts: ["Jot", "What to paint"], faint: true })
      assert.deepStrictEqual(yield* boxIn(Look.classic, "a cat"), { texts: ["Jot", "a cat"], faint: false })
      assert.deepStrictEqual(yield* boxIn(Look.nodes2, ""), { texts: ["Jot", "text"], faint: false })
    })
  )

  it.effect("gives its place in Nodes 2.0 to a picture of the node, when it is one to work on", () =>
    Effect.gen(function* () {
      const inputs = { compare_view: ["IMAGECOMPARE", {}], tone: ["CURVE", {}] }
      const Compare = { name: "Compare", input: { required: inputs }, output: [] }
      const file = { nodes: [{ id: 1, type: "Compare", size: [300, 400], widgets_values: ["", null] }] }
      const options = { classes: specsOf({ Compare }), look: Look.nodes2 }
      const without = Array.map(placesOf(yield* shownIn(file, options)), ([text]) => text)
      assert.deepStrictEqual(without, ["Compare", "No images to compare", "Curve"])
      const dot = yield* WorkflowImage.png(yield* viewOf({ nodes: [] }), { size: { width: 40, height: 30 } })
      const pictures = { "1": Option.getOrThrow(WorkflowView.picture(dot)) }
      const withOne = Array.map(placesOf(yield* shownIn(file, { ...options, pictures })), ([text]) => text)
      assert.deepStrictEqual(withOne, ["Compare", "Curve", "80 \u{d7} 60"])
      // Its socket stays, for a link that feeds it.
      const [node] = file.nodes
      const socket = { name: "compare_view", type: "IMAGECOMPARE", widget: { name: "compare_view" }, link: 1 }
      const linked = {
        nodes: [
          { ...node, inputs: [socket] },
          { id: 2, type: "Source", outputs: [{ name: "any", type: "*" }], pos: [-400, 0] }
        ],
        links: [[1, 2, 0, 1, 0, "*"]]
      }
      const texts = textsOf(yield* shownIn(linked, { ...options, pictures }), "1")
      assert.deepStrictEqual(
        Array.map(texts, ({ text }) => text),
        ["Compare", "compare_view", "Curve", "80 \u{d7} 60"]
      )
    })
  )

  it.effect("leaves a size to a picture in Nodes 2.0, as the editor does, but for what a link feeds", () =>
    Effect.gen(function* () {
      const under = Effect.fnUntraced(function* (
        classType: string,
        required: Readonly<Record<string, unknown>>,
        linked: ReadonlyArray<string>
      ) {
        const slots = ["background", "x", "width", "height"]
        const linkOf = (name: string) => (Array.contains(linked, name) ? slots.indexOf(name) + 1 : null)
        const file = {
          nodes: [
            { id: 1, type: "Source", outputs: [{ name: "any", type: "*" }], pos: [-400, 0] },
            {
              id: 2,
              type: classType,
              size: [300, 200],
              inputs: Array.map(slots, (name) => ({
                name,
                type: "*",
                link: linkOf(name),
                ...(name === "background" ? {} : { widget: { name } })
              }))
            }
          ],
          links: Array.map(linked, (name) => [linkOf(name), 1, 0, 2, slots.indexOf(name), "*"])
        }
        const classes = specsOf({ [classType]: { name: classType, input: { required }, output: [] } })
        const [, ...texts] = textsOf(yield* shownIn(file, { classes, look: Look.nodes2 }), "2")
        return Array.map(texts, ({ text }) => text)
      })
      // The size of a picture to put boxes on is that of its background, once there is one.
      const size = { background: ["IMAGE", {}], width: ["INT", { default: 640 }], height: ["INT", { default: 480 }] }
      const boxes = (...linked: ReadonlyArray<string>) => under("CreateBoundingBoxes", size, linked)
      assert.deepStrictEqual(yield* boxes(), ["background", "width", "640", "height", "480"])
      assert.deepStrictEqual(yield* boxes("width"), ["background", "width", "height", "480"])
      assert.deepStrictEqual(yield* boxes("background"), ["background"])
      assert.deepStrictEqual(yield* boxes("background", "height"), ["background", "height"])
      // Where a crop is taken from is always set on its picture.
      const region = { crop_region: ["BOUNDING_BOX", { component: "ImageCrop" }] }
      assert.notInclude(yield* under("ImageCropV2", region, []), "x")
      assert.include(yield* under("ImageCropV2", region, ["x"]), "x")
    })
  )

  it.effect("shows each color of a palette in Nodes 2.0, and one more box while it takes another", () =>
    Effect.gen(function* () {
      const Paint = { name: "Paint", input: { required: { palette: ["COLORS", {}] } }, output: [] }
      const drawnWith = (look: Look.Look, palette: unknown) =>
        Effect.gen(function* () {
          const file = { nodes: [{ id: 1, type: "Paint", size: [300, 80], widgets_values: [palette] }] }
          return yield* shownIn(file, { classes: specsOf({ Paint }), look })
        })
      const few = yield* drawnWith(Look.nodes2, ["#0a1628", "#8b0000"])
      assert.deepStrictEqual(boxesOf(few), [
        ["#0a1628", 19],
        ["#8b0000", 19],
        ["#313235", 25]
      ])
      const full = Array.makeBy(16, (index) => `#0000${index + 10}`)
      assert.deepStrictEqual(
        boxesOf(yield* drawnWith(Look.nodes2, full)),
        Array.map(full, (color) => [color, 19])
      )
      // More than 16 still draw (the editor only hides the "+" button), up to the safety bound.
      const twenty = Array.makeBy(20, (index) => `#0000${index + 10}`)
      assert.lengthOf(boxesOf(yield* drawnWith(Look.nodes2, twenty)), 20)
      const huge = Array.makeBy(1000, () => "#123456")
      assert.lengthOf(boxesOf(yield* drawnWith(Look.nodes2, huge)), 256)
      // A file can hold anything there.
      assert.deepStrictEqual(boxesOf(yield* drawnWith(Look.nodes2, [1, 2])), [["#313235", 25]])
      assert.deepInclude(strengths(yield* drawnWith(Look.classic, full)), ["Colors: Node 2.0 only", 1])
    })
  )

  // As measured in the editor, for nodes 270 and 210 wide.
  it.effect("cuts a value that is too long for its row in Nodes 2.0, and begins it at the left of its room", () =>
    Effect.gen(function* () {
      const file = {
        nodes: [
          { id: 1, type: "SaveImage", size: [270, 100], widgets_values: ["a/long/path/of/many/folders/to/a/picture"] },
          { id: 2, type: "SaveImage", size: [270, 100], widgets_values: ["a/short/path"] },
          {
            id: 3,
            type: "KSampler",
            size: [210, 262],
            widgets_values: [1125899906842624, "randomize", 20, 8, "dpmpp_2m_sde_heun_gpu", "normal", 1]
          }
        ]
      }
      const places = placesOf(yield* shownIn(file, { look: Look.nodes2 }))
      const cut = Array.filter(places, ([text]) => String.endsWith(text, "\u{2026}"))
      assert.deepStrictEqual(
        Array.map(cut, ([text, x, end]) => [String.slice(text, 0, 6), x, end]),
        [
          ["a/long", 20, "start"],
          // After the mark of its "control after generate".
          ["112589", 92, "start"],
          ["dpmpp_", 52, "start"]
        ]
      )
      assert.deepInclude(places, ["a/short/path", 250, "end"])
    })
  )

  // As measured in the editor for nodes 136 and 190 high.
  it.effect("plays a sound at the bottom of its row, no higher than Chrome makes a player", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* playerIn(136), [["#3a3a3a", 60, 42]])
      assert.deepStrictEqual(yield* playerIn(190), [["#3a3a3a", 102, 54]])
    })
  )

  // Chrome's player follows the theme, not how light its nodes are.
  it.effect("plays a sound on a light player in a light theme", () =>
    Effect.gen(function* () {
      for (const [light, lightness, color] of [
        [true, 0, "#f1f3f4"],
        [false, 0.5, "#3a3a3a"]
      ] as const) {
        const colors = { litegraph_base: { NODE_LIGHTNESS: lightness } }
        const theme = yield* Theme.fromFile({ id: "mine", light_theme: light, colors })
        assert.deepStrictEqual(yield* playerIn(136, theme), [[color, 60, 42]])
      }
    })
  )
})
