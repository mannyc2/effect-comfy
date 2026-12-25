import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Predicate, Record, Result, Schema, Struct } from "effect"
import { NodeSpec } from "../../src/workflow/index.ts"
import { objectInfo } from "../../src/testing/Samples.ts"

const specs = Effect.map(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(objectInfo), (info) =>
  NodeSpec.fromObjectInfo(info)
)

const inputOf = (spec: NodeSpec.NodeSpec | undefined, name: string) =>
  Array.findFirst(spec?.inputs ?? [], (slot) => slot.name === name).pipe(
    Option.getOrElse(() => assert.fail(`no input ${name}`))
  )

// Whether an integer input has a control widget, and the mode it starts in.
const control = (name: string, options: object) => {
  const spec = NodeSpec.inputSlot(name, ["INT", options], true).spec
  return NodeSpec.InputSpec.guards.Int(spec) ? [spec.control, spec.controlMode] : assert.fail("not an Int")
}

// How `RpcCli` reads a flag for a finite number field.
const decodeFlag = Schema.decodeUnknownResult(Schema.toCodecStringTree(Schema.Finite))

const accepts = (spec: NodeSpec.InputSpec, value: unknown) =>
  Option.match(NodeSpec.valueSchema(spec), {
    onNone: () => false,
    onSome: (schema) => Schema.is(schema)(value)
  })

// The kind of file a choice list with these options uploads.
const uploadWith = (options: Readonly<Record<string, unknown>>) => {
  const spec = NodeSpec.inputSlot("file", ["COMBO", { options: ["a"], ...options }], true).spec
  return NodeSpec.InputSpec.guards.Combo(spec) ? spec.upload : undefined
}

// Where a choice list with this for its `remote` comes from.
const remoteOf = (remote: unknown) => {
  const { spec } = NodeSpec.inputSlot("file", ["COMBO", { remote }], true)
  return NodeSpec.InputSpec.guards.Combo(spec) ? spec.remote : assert.fail("not a Combo")
}

// The names of what comes with an input that holds this, and what each is called.
const labelsOf = (slot: NodeSpec.InputSlot, value: unknown) =>
  Array.map(NodeSpec.expandedInputs(slot, value), ({ display, name }) => [name, display?.label])

const decoded = (spec: NodeSpec.InputSpec, value: unknown) =>
  Option.flatMap(NodeSpec.valueSchema(spec), (schema) => Schema.decodeUnknownOption(schema)(value))

// The inputs a DynamicGroup holding `count` adds: their names, and whether each is required.
const rowsOf = (group: NodeSpec.InputSlot, count: unknown): ReadonlyArray<readonly [string, boolean]> =>
  Array.map(NodeSpec.expandedInputs(group, count), (slot) => [slot.name, slot.required] as const)

// What the fields of two such rows are called.
const rowLabels = (group: NodeSpec.InputSlot): ReadonlyArray<string | undefined> =>
  Array.map(NodeSpec.expandedInputs(group, 2), ({ display }) => display?.label)

const matching = (template_id: string, allowed_types: string) => [
  "COMFY_MATCHTYPE_V3",
  { template: { template_id, allowed_types } }
]

// The types of two outputs, of which the first gives what one of these inputs is given.
const outputTypes = (output_matchtypes: ReadonlyArray<string | null> | null, inputs: Record<string, unknown>) =>
  Effect.map(
    Effect.orDie(
      Schema.decodeEffect(NodeSpec.NodeDefinition)({
        name: "Example",
        output: ["COMFY_MATCHTYPE_V3", "INT"],
        output_matchtypes,
        input: { required: { size: ["INT", {}] }, optional: inputs }
      })
    ),
    (definition) =>
      Array.map(NodeSpec.fromDefinition("Example", definition).outputs, (slot) => [slot.type, slot.allowedTypes])
  )

// What a class with this in its definition is marked as.
const marks = (given: { readonly api_node?: boolean | null; readonly deprecated?: boolean | null }) =>
  Effect.map(
    Effect.orDie(Schema.decodeEffect(NodeSpec.NodeDefinition)({ name: "Marked", output: [], input: {}, ...given })),
    (definition) => Struct.pick(NodeSpec.fromDefinition("Marked", definition), ["apiNode", "deprecated"])
  )

// Row `index` of LoadLoraModel's loras, with its `enabled` made optional.
const loraRow = (index: number) =>
  [
    [`loras.${index}.lora_name`, true],
    [`loras.${index}.strength`, true],
    [`loras.${index}.enabled`, false]
  ] as const

describe("NodeSpec", () => {
  it.effect("reads value inputs, with their ranges and defaults", () =>
    Effect.gen(function* () {
      const { EmptyLatentImage, KSampler } = yield* specs
      assert.deepStrictEqual(inputOf(EmptyLatentImage, "width").spec, {
        _tag: "Int",
        default: 512,
        min: 16,
        max: 16384,
        step: 8,
        control: false
      })
      assert.deepStrictEqual(inputOf(KSampler, "cfg").spec, {
        _tag: "Float",
        default: 8,
        min: 0,
        max: 100,
        step: 0.1,
        control: false
      })
    })
  )

  it.effect("marks seeds by their control widget", () =>
    Effect.gen(function* () {
      const { KSampler } = yield* specs
      const seed = inputOf(KSampler, "seed").spec
      assert.isTrue(NodeSpec.InputSpec.guards.Int(seed) && seed.control)
      const steps = inputOf(KSampler, "steps").spec
      assert.isTrue(NodeSpec.InputSpec.guards.Int(steps) && !steps.control)
    })
  )

  // ComfyUI 0.46.4 declares PrimitiveInt's value, SeedNode's seed and one
  // more with `"fixed"`, and 216 others with `true`.
  it("reads the mode an integer's control widget starts in, as the editor does", () => {
    assert.deepStrictEqual(control("value", { control_after_generate: "fixed" }), [true, "fixed"])
    assert.deepStrictEqual(control("value", { control_after_generate: "increment" }), [true, "increment"])
    assert.deepStrictEqual(control("seed", { control_after_generate: true }), [true, "randomize"])
    assert.deepStrictEqual(control("noise_seed", {}), [true, "randomize"])
    // Other text names the widget, in a group node; its mode is the default.
    assert.deepStrictEqual(control("value", { control_after_generate: "seed control" }), [true, "randomize"])
    assert.deepStrictEqual(control("seed", { control_after_generate: false }), [false, undefined])
    assert.deepStrictEqual(control("seed", { control_after_generate: "" }), [false, undefined])
    assert.deepStrictEqual(control("value", { control_after_generate: "" }), [false, undefined])
    assert.deepStrictEqual(control("steps", {}), [false, undefined])
  })

  it.effect("reads both forms of choice lists", () =>
    Effect.gen(function* () {
      const { ImageScaleBy, KSampler, LoadImage } = yield* specs
      assert.deepStrictEqual(inputOf(KSampler, "sampler_name").spec, {
        _tag: "Combo",
        options: ["euler", "euler_ancestral", "dpmpp_2m"],
        default: undefined,
        upload: undefined,
        control: false
      })
      assert.deepStrictEqual(inputOf(ImageScaleBy, "upscale_method").spec, {
        _tag: "Combo",
        options: ["nearest-exact", "bilinear", "area"],
        default: "bilinear",
        upload: undefined,
        control: false
      })
      const image = inputOf(LoadImage, "image").spec
      assert.isTrue(NodeSpec.InputSpec.guards.Combo(image) && image.upload === "image")
    })
  )

  it("reads which kind of file a choice list uploads, a 3D model's file_upload too", () => {
    assert.strictEqual(uploadWith({ image_upload: true }), "image")
    assert.strictEqual(uploadWith({ animated_image_upload: true }), "image")
    assert.strictEqual(uploadWith({ video_upload: true }), "video")
    assert.strictEqual(uploadWith({ audio_upload: true }), "audio")
    // Load3D's model_file, as ComfyUI 0.46.4 declares it.
    assert.strictEqual(uploadWith({ multiselect: false, file_upload: true }), "model")
    assert.strictEqual(uploadWith({ image_upload: false }), undefined)
  })

  it.effect("reads links, union types, any, and dynamic inputs", () =>
    Effect.gen(function* () {
      const { ExampleDynamic, KSampler } = yield* specs
      assert.deepStrictEqual(inputOf(KSampler, "model").spec, { _tag: "Link", types: ["MODEL"] })
      assert.deepStrictEqual(inputOf(ExampleDynamic, "either").spec, { _tag: "Link", types: ["IMAGE", "MASK"] })
      assert.deepStrictEqual(inputOf(ExampleDynamic, "anything").spec, { _tag: "Link", types: ["*"] })
      // An Autogrow without a template it can read.
      assert.deepStrictEqual(inputOf(ExampleDynamic, "values").spec, { _tag: "Dynamic", type: "COMFY_AUTOGROW_V3" })
    })
  )

  it("reads an Autogrow's template, how it names its copies, and how many it requires", () => {
    // BatchImagesNode's images, as ComfyUI 0.46.4 declares it.
    const images = NodeSpec.inputSlot(
      "images",
      [
        "COMFY_AUTOGROW_V3",
        { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image", min: 2, max: 50 } }
      ],
      true
    )
    assert.deepStrictEqual(images.spec, {
      _tag: "Autogrow",
      names: { _tag: "Prefix", prefix: "image", max: 50 },
      min: 2,
      template: ["IMAGE", {}],
      required: true
    })
    assert.isFalse(NodeSpec.takesValue(images.spec))
    const copies = NodeSpec.expandedInputs(images, undefined)
    assert.strictEqual(copies.length, 50)
    assert.deepStrictEqual(
      Array.map(Array.take(copies, 3), (slot) => [slot.name, slot.required, slot.spec]),
      [
        ["images.image0", true, { _tag: "Link", types: ["IMAGE"] }],
        ["images.image1", true, { _tag: "Link", types: ["IMAGE"] }],
        ["images.image2", false, { _tag: "Link", types: ["IMAGE"] }]
      ]
    )
    // StringFormat's values, named from a list; a widget's copies are
    // sockets, as ComfyUI sends them.
    const values = NodeSpec.inputSlot(
      "values",
      [
        "COMFY_AUTOGROW_V3",
        {
          template: {
            input: { required: { value: ["FLOAT", { default: 0, forceInput: true }] } },
            names: ["a", "b"],
            min: 0
          }
        }
      ],
      true
    )
    assert.deepStrictEqual(
      Array.map(NodeSpec.expandedInputs(values, undefined), (slot) => [slot.name, slot.required, slot.forceInput]),
      [
        ["values.a", false, true],
        ["values.b", false, true]
      ]
    )
    // ReferenceMultiLatent's images: a template in `optional` makes none of
    // the copies required, whatever `min` says.
    const references = NodeSpec.inputSlot(
      "images",
      [
        "COMFY_AUTOGROW_V3",
        {
          template: { input: { required: {}, optional: { image: ["IMAGE", {}] } }, prefix: "image_", min: 1, max: 4 }
        }
      ],
      true
    )
    assert.isTrue(NodeSpec.InputSpec.guards.Autogrow(references.spec))
    assert.isFalse(Array.some(NodeSpec.expandedInputs(references, undefined), (slot) => slot.required))
    // Names win over a prefix, as ComfyUI reads them; a template with neither,
    // or with no input, is not an Autogrow this module can read.
    const both = NodeSpec.inputSlot(
      "both",
      [
        "COMFY_AUTOGROW_V3",
        { template: { input: { required: { x: ["INT"] } }, names: ["x"], prefix: "p", max: 3, min: 0 } }
      ],
      true
    )
    assert.deepStrictEqual(
      Array.map(NodeSpec.expandedInputs(both, undefined), (slot) => slot.name),
      ["both.x"]
    )
    for (const template of [
      { input: { required: { x: ["INT"] } }, min: 0 },
      { input: { required: {}, optional: {} }, prefix: "p", max: 3, min: 0 }
    ]) {
      assert.deepStrictEqual(NodeSpec.inputSlot("odd", ["COMFY_AUTOGROW_V3", { template }], true).spec, {
        _tag: "Dynamic",
        type: "COMFY_AUTOGROW_V3"
      })
    }
  })

  it("reads a bound past 2^53 as the nearest number within it, so a check passes nothing ComfyUI refuses", () => {
    // KSampler's seed goes to 0xffffffffffffffff, which JSON reads as 2^64.
    const seed = NodeSpec.inputSlot("seed", ["INT", { default: 0, min: 0, max: 2 ** 64 }], true)
    assert.deepStrictEqual(seed.spec, {
      _tag: "Int",
      default: 0,
      min: 0,
      max: 2 ** 64 - 2048,
      step: undefined,
      control: true,
      controlMode: "randomize"
    })
    const schema = Option.getOrThrow(NodeSpec.valueSchema(seed.spec))
    assert.isTrue(Schema.is(schema)(2 ** 64 - 2048))
    assert.isFalse(Schema.is(schema)(2 ** 64))
    const signed = NodeSpec.inputSlot("offset", ["FLOAT", { min: -(2 ** 64), max: Number.MAX_SAFE_INTEGER }], true)
    assert.isTrue(NodeSpec.InputSpec.guards.Float(signed.spec) && signed.spec.min === -(2 ** 64 - 2048))
    // A bound JavaScript holds exactly is read as it is.
    assert.isTrue(NodeSpec.InputSpec.guards.Float(signed.spec) && signed.spec.max === Number.MAX_SAFE_INTEGER)
  })

  it("reads a DynamicGroup's rows: each of its fields under the row's index, for as many rows as the editor holds", () => {
    // LoadLoraModel's loras, as ComfyUI 0.46.4 declares it, with an optional field added.
    const fields = {
      required: {
        lora_name: ["COMBO", { multiselect: false, options: [] }],
        strength: ["FLOAT", { default: 1, min: -100, max: 100, step: 0.01 }]
      },
      optional: { enabled: ["BOOLEAN", { default: true }] }
    }
    const loras = NodeSpec.inputSlot(
      "loras",
      ["COMFY_DYNAMICGROUP_V3", { template: fields, min: 1, max: 20, group_name: "LoRA" }],
      true
    )
    assert.deepStrictEqual(loras.spec, { _tag: "DynamicGroup", min: 1, max: 20, ...fields })
    // Each field is labelled with its row, as `fieldLabel` does it there: by
    // the class's name for a row, or else the input's.
    assert.deepStrictEqual(rowLabels(loras), [
      "LoRA #1 lora_name",
      "LoRA #1 strength",
      "LoRA #1 enabled",
      "LoRA #2 lora_name",
      "LoRA #2 strength",
      "LoRA #2 enabled"
    ])
    const steps = { required: { count: ["INT", { display_name: "Steps", advanced: true }] } }
    const stages = NodeSpec.inputSlot("stages", ["COMFY_DYNAMICGROUP_V3", { template: steps }], true)
    assert.deepStrictEqual(rowLabels(stages), ["stages #1 Steps", "stages #2 Steps"])
    assert.deepStrictEqual(NodeSpec.expandedInputs(stages, 1)[0]?.display, { label: "stages #1 Steps", advanced: true })
    // The group's count is saved, never sent.
    assert.isFalse(NodeSpec.takesValue(loras.spec))
    assert.deepStrictEqual(
      Array.map(NodeSpec.expandedInputs(loras, 1), (slot) => slot.spec),
      [
        { _tag: "Combo", options: [], default: undefined, upload: undefined, control: false },
        { _tag: "Float", default: 1, min: -100, max: 100, step: 0.01, control: false },
        { _tag: "Boolean", default: true }
      ]
    )
    const rows = (count: unknown) => rowsOf(loras, count)
    assert.deepStrictEqual(rows(2), [...loraRow(0), ...loraRow(1)])
    // As the editor holds them: at least `min` rows, the whole part of a
    // count, and `min` for a count that is not a number.
    assert.deepStrictEqual(rows(0), loraRow(0))
    assert.deepStrictEqual(rows(2.9), [...loraRow(0), ...loraRow(1)])
    assert.deepStrictEqual(rows("2"), loraRow(0))
    // No more than the editor allocates, which refuses to load more: 256
    // rows, or fewer of a group of many fields (3 widgets each, and 1 a row,
    // within 4096).
    assert.strictEqual(NodeSpec.expandedInputs(loras, 1e9).length, 256 * 3)
    const wide = NodeSpec.inputSlot(
      "wide",
      [
        "COMFY_DYNAMICGROUP_V3",
        { template: { required: Record.fromEntries(Array.makeBy(100, (index) => [`f${index}`, ["INT"]] as const)) } }
      ],
      false
    )
    assert.strictEqual(NodeSpec.expandedInputs(wide, 1e9).length, 13 * 100)
    // Without `min` or `max`, a group takes from no rows to ComfyUI's 20, and
    // holds none until it is given some.
    assert.deepStrictEqual(
      Array.map([wide.spec], (spec) => (NodeSpec.InputSpec.guards.DynamicGroup(spec) ? [spec.min, spec.max] : [])),
      [[0, 20]]
    )
    assert.deepStrictEqual(NodeSpec.expandedInputs(wide, undefined), [])
    // A group without a template it can read has no rows.
    const unread = NodeSpec.inputSlot("rows", ["COMFY_DYNAMICGROUP_V3", {}], true)
    assert.deepStrictEqual(unread.spec, { _tag: "Dynamic", type: "COMFY_DYNAMICGROUP_V3" })
    assert.deepStrictEqual(NodeSpec.expandedInputs(unread, 3), [])
    const isGroup = Schema.is(NodeSpec.InputSpec)
    assert.isTrue(isGroup({ _tag: "DynamicGroup", min: 0, max: 1, required: {}, optional: {} }))
    assert.isFalse(isGroup({ _tag: "DynamicGroup", min: -1, max: 1, required: {}, optional: {} }))
    assert.isFalse(isGroup({ _tag: "DynamicGroup", min: 0, max: 0, required: {}, optional: {} }))
  })

  it("reads where a choice list comes from, and whether a button asks for it again", () => {
    const route = "/internal/files/output"
    assert.deepStrictEqual(
      Array.map([{ route, refresh_button: true }, { route, refresh_button: null }, { route }], (each) =>
        remoteOf(each)
      ),
      [
        { route, refreshButton: true },
        { route, refreshButton: false },
        { route, refreshButton: false }
      ]
    )
    // Without a route there is nowhere to ask.
    assert.deepStrictEqual(
      Array.map([{ refresh_button: true }, "/files", null], (each) => remoteOf(each)),
      [undefined, undefined, undefined]
    )
  })

  it("calls what comes with an option or a list by its own name, whatever its class calls it", () => {
    const size = ["COMBO", { options: ["1K"], display_name: "how large", advanced: true }]
    const engine = NodeSpec.inputSlot(
      "engine",
      ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "pro", inputs: { required: { size } } }] }],
      true
    )
    assert.deepStrictEqual(labelsOf(engine, "pro"), [["engine.size", "size"]])
    assert.strictEqual(NodeSpec.expandedInputs(engine, "pro")[0]?.display?.advanced, true)
    const template = {
      input: { required: { image: ["IMAGE", { display_name: "a picture" }] } },
      prefix: "image",
      min: 0,
      max: 2
    }
    assert.deepStrictEqual(labelsOf(NodeSpec.inputSlot("images", ["COMFY_AUTOGROW_V3", { template }], true), null), [
      ["images.image0", "image0"],
      ["images.image1", "image1"]
    ])
  })

  it("reads the widget the editor draws for an input by its type, and keeps a socketless widget", () => {
    // Painter's mask and ColorToRGBInt's color, as ComfyUI 0.46.4 declares them.
    const mask = NodeSpec.inputSlot(
      "mask",
      ["STRING", { widgetType: "PAINTER", image_upload: true, default: "", socketless: true, multiline: false }],
      true
    )
    assert.deepStrictEqual(mask.spec, { _tag: "String", default: "", multiline: false, dynamicPrompts: false })
    assert.strictEqual(mask.widgetType, "PAINTER")
    assert.strictEqual(mask.socketless, true)
    const color = NodeSpec.inputSlot("color", ["COLOR", { default: "#ffffff", socketless: true }], true)
    assert.deepStrictEqual(color.spec, { _tag: "Link", types: ["COLOR"], default: "#ffffff" })
    assert.strictEqual(color.socketless, true)
    // LTXVEmptyLatentAudio's frame_rate takes either type, in the FLOAT widget.
    const frameRate = NodeSpec.inputSlot("frame_rate", ["FLOAT,INT", { default: 25, widgetType: "FLOAT" }], true)
    assert.isTrue(NodeSpec.InputSpec.guards.Float(frameRate.spec))
    assert.strictEqual(frameRate.socketless, undefined)
    // A V3 node writes a missing default as null.
    assert.deepStrictEqual(NodeSpec.inputSlot("box", ["BOUNDING_BOX", { default: null }], true).spec, {
      _tag: "Link",
      types: ["BOUNDING_BOX"]
    })
  })

  it.effect("reads how a class asks for the widget of an input to be shown", () =>
    Effect.gen(function* () {
      const definition = yield* Effect.orDie(
        Schema.decodeEffect(NodeSpec.NodeDefinition)({
          name: "Shown",
          output: [],
          input: {
            required: {
              strength: ["FLOAT", { default: 1, display_name: "Strength", display: "slider" }],
              tiled: ["BOOLEAN", { label_on: "tiled", label_off: "whole", advanced: true }],
              state: ["STRING", { default: "", hidden: true }],
              prompt: ["STRING", { multiline: true, placeholder: "What to draw" }],
              loras: ["COMFY_DYNAMICGROUP_V3", { template: { required: {} }, min: 1, max: 20, group_name: "LoRA" }],
              // What a V3 class declares without setting it.
              plain: ["INT", { display_name: null, display: null, placeholder: null, hidden: false, advanced: null }],
              // One option that is no text does not make the input unreadable.
              odd: ["INT", { default: 3, display_name: 3 }]
            }
          }
        })
      )
      const { inputs } = NodeSpec.fromDefinition("Shown", definition)
      assert.deepStrictEqual(Record.fromEntries(Array.map(inputs, ({ display, name }) => [name, display] as const)), {
        strength: { label: "Strength", widget: "slider" },
        tiled: { on: "tiled", off: "whole", advanced: true },
        state: { hidden: true },
        prompt: { placeholder: "What to draw" },
        loras: { row: "LoRA" },
        plain: undefined,
        odd: undefined
      })
      const [strength, tiled, state, prompt, loras, plain, odd] = Array.map(inputs, ({ spec }) => spec)
      assert.isTrue(Predicate.isTagged(strength, "Float"))
      assert.isTrue(Predicate.isTagged(tiled, "Boolean"))
      assert.isTrue(Predicate.isTagged(state, "String"))
      assert.isTrue(Predicate.isTagged(prompt, "String"))
      assert.isTrue(Predicate.isTagged(loras, "DynamicGroup"))
      assert.isTrue(Predicate.isTagged(plain, "Int"))
      assert.isTrue(Predicate.isTagged(odd, "Int"))
    })
  )

  it.effect("marks a partner node, which runs a paid API, and a deprecated one", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* marks({ api_node: true }), { apiNode: true })
      assert.deepStrictEqual(yield* marks({ deprecated: true }), { deprecated: true })
      assert.deepStrictEqual(yield* marks({ api_node: false, deprecated: false }), {})
      assert.deepStrictEqual(yield* marks({ api_node: null, deprecated: null }), {})
      assert.deepStrictEqual(yield* marks({}), {})
    })
  )

  it.effect("orders inputs as the editor does and keeps nulls from V3 nodes out", () =>
    Effect.gen(function* () {
      const { ExampleDynamic, ImageScaleBy, SaveImage } = yield* specs
      assert.deepStrictEqual(
        Array.map(ImageScaleBy?.inputs ?? [], (slot) => [slot.name, slot.required]),
        [
          ["image", true],
          ["upscale_method", true],
          ["scale_by", true],
          ["mask", false],
          ["sharpen", false]
        ]
      )
      assert.strictEqual(inputOf(ImageScaleBy, "scale_by").tooltip, undefined)
      assert.deepStrictEqual(SaveImage?.hidden, ["prompt", "extra_pnginfo"])
      assert.strictEqual(SaveImage?.outputNode, true)
      assert.strictEqual(ImageScaleBy?.module, "comfy_extras.nodes_images")
      assert.strictEqual(ExampleDynamic?.displayName, "ExampleDynamic")
      assert.strictEqual(ExampleDynamic?.outputNode, false)
    })
  )

  it.effect("names outputs, falling back to their type", () =>
    Effect.gen(function* () {
      const { CheckpointLoaderSimple, ExampleDynamic } = yield* specs
      assert.deepStrictEqual(CheckpointLoaderSimple?.outputs, [
        { name: "MODEL", type: "MODEL", isList: false },
        { name: "CLIP", type: "CLIP", isList: false },
        { name: "VAE", type: "VAE", isList: false }
      ])
      assert.deepStrictEqual(ExampleDynamic?.outputs, [{ name: "COMBO", type: "COMBO", isList: false }])
    })
  )

  it.effect("names outputs by their types when a class gives no list of names", () =>
    Effect.gen(function* () {
      const output = [["euler", "heun"], "MODEL"]
      const namesFrom = (output_name: unknown) =>
        Schema.decodeUnknownEffect(NodeSpec.NodeDefinition)({ name: "Pick", input: {}, output, output_name }).pipe(
          Effect.map((definition) =>
            Array.map(NodeSpec.fromDefinition("Pick", definition).outputs, (given) => given.name)
          )
        )
      // A class without RETURN_NAMES: ComfyUI sends its types as the names.
      assert.deepStrictEqual(yield* namesFrom(output), ["COMBO", "MODEL"])
      // RETURN_NAMES = ("sampler"), which Python reads as a text.
      assert.deepStrictEqual(yield* namesFrom("sampler"), ["COMBO", "MODEL"])
      assert.deepStrictEqual(yield* namesFrom(["sampler", "model"]), ["sampler", "model"])
    })
  )

  it("reads each output's name and list flag by its place, past the end of either list or at a null", () => {
    const spec = NodeSpec.fromDefinition("Split", {
      name: "Split",
      input: {},
      output: ["IMAGE", "INT", ["a", "b"]],
      output_name: ["images"],
      output_is_list: [true, null]
    })
    assert.deepStrictEqual(spec.outputs, [
      { name: "images", type: "IMAGE", isList: true },
      { name: "INT", type: "INT", isList: false },
      { name: "COMBO", type: "COMBO", isList: false }
    ])
  })

  it("reads an input of several types as the widget its widgetType names", () => {
    // LTXVEmptyLatentAudio's frame_rate, as ComfyUI 0.46.0 lists it.
    const slot = NodeSpec.inputSlot("frame_rate", ["FLOAT,INT", { default: 25, widgetType: "FLOAT", min: 1 }], true)
    assert.deepStrictEqual(slot.spec, {
      _tag: "Float",
      default: 25,
      min: 1,
      max: undefined,
      step: undefined,
      control: false
    })
    // It still takes a link of either type.
    assert.strictEqual(slot.socketType, "FLOAT,INT")
    assert.isUndefined(NodeSpec.inputSlot("fps", ["FLOAT", { widgetType: "FLOAT" }], true).socketType)
  })

  it.effect("reads a MatchType input as a link of the types its template allows, and its output as any type", () =>
    Effect.gen(function* () {
      // ComfySwitchNode, as ComfyUI 0.46.4 declares it.
      const definition = yield* Effect.orDie(
        Schema.decodeEffect(NodeSpec.NodeDefinition)({
          name: "ComfySwitchNode",
          output: ["COMFY_MATCHTYPE_V3"],
          output_name: ["output"],
          input: {
            required: { switch: ["BOOLEAN", {}] },
            optional: {
              on_false: ["COMFY_MATCHTYPE_V3", { lazy: true, template: { template_id: "switch", allowed_types: "*" } }],
              on_true: ["COMFY_MATCHTYPE_V3", { lazy: true, template: { template_id: "switch", allowed_types: "*" } }]
            }
          }
        })
      )
      const spec = NodeSpec.fromDefinition("ComfySwitchNode", definition)
      assert.deepStrictEqual(inputOf(spec, "on_false").spec, { _tag: "Link", types: ["*"] })
      assert.deepStrictEqual(spec.outputs, [{ name: "output", type: "*", isList: false }])
      // ResizeImageMaskNode's input, one without template_id, an empty type list,
      // and one whose template the editor cannot read.
      const input = ["COMFY_MATCHTYPE_V3", { template: { template_id: "input_type", allowed_types: "IMAGE,MASK" } }]
      assert.deepStrictEqual(NodeSpec.inputSlot("input", input, true).spec, { _tag: "Link", types: ["IMAGE", "MASK"] })
      assert.deepStrictEqual(
        NodeSpec.inputSlot("unnamed", ["COMFY_MATCHTYPE_V3", { template: { allowed_types: "IMAGE, , MASK" } }], true)
          .spec,
        { _tag: "Link", types: ["IMAGE", "MASK"] }
      )
      assert.deepStrictEqual(
        NodeSpec.inputSlot(
          "empty",
          ["COMFY_MATCHTYPE_V3", { template: { template_id: "any", allowed_types: "" } }],
          true
        ).spec,
        { _tag: "Link", types: ["*"] }
      )
      assert.deepStrictEqual(NodeSpec.inputSlot("odd", ["COMFY_MATCHTYPE_V3", {}], true).spec, {
        _tag: "Link",
        types: ["*"]
      })
    })
  )

  it.effect("says which types an output can have that gives what its node is given", () =>
    Effect.gen(function* () {
      const picture = { mask: matching("other", "MASK"), image: matching("input_type", "IMAGE,MASK") }
      assert.deepStrictEqual(yield* outputTypes(["input_type", null], picture), [
        ["*", ["IMAGE", "MASK"]],
        ["INT", undefined]
      ])
      // A template that allows any type, one that no input has, and a ComfyUI that names none.
      const any = [
        ["*", undefined],
        ["INT", undefined]
      ]
      assert.deepStrictEqual(yield* outputTypes(["switch", null], { on_true: matching("switch", "*") }), any)
      assert.deepStrictEqual(yield* outputTypes(["gone", null], picture), any)
      assert.deepStrictEqual(yield* outputTypes(null, picture), any)
    })
  )

  it.effect("says it too when the input is one that another holds", () =>
    Effect.gen(function* () {
      const fields = { required: { image: matching("it", "IMAGE,MASK") } }
      const holders = [
        ["COMFY_AUTOGROW_V3", { template: { input: fields, prefix: "image", min: 1, max: 9 } }],
        ["COMFY_DYNAMICGROUP_V3", { template: fields, min: 1 }],
        ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "none" }, { key: "one", inputs: fields }] }]
      ]
      for (const holder of holders) {
        const [first] = yield* outputTypes(["it", null], { size: ["INT", {}], holder })
        assert.deepStrictEqual(first, ["*", ["IMAGE", "MASK"]])
      }
    })
  )

  it("keeps a spec it cannot read as opaque", () => {
    assert.deepStrictEqual(NodeSpec.inputSlot("odd", ["INT", { min: "low" }], true).spec, {
      _tag: "Opaque",
      type: "INT"
    })
    assert.deepStrictEqual(NodeSpec.inputSlot("odd", 42, false).spec, { _tag: "Opaque", type: "unknown" })
  })

  it.effect("checks values as ComfyUI does", () =>
    Effect.gen(function* () {
      const { ImageScaleBy, KSampler } = yield* specs
      const steps = inputOf(KSampler, "steps").spec
      assert.isTrue(accepts(steps, 30))
      assert.isFalse(accepts(steps, 0))
      assert.isFalse(accepts(steps, 2.5))
      assert.isFalse(accepts(steps, "30"))
      const sampler = inputOf(KSampler, "sampler_name").spec
      assert.isTrue(accepts(sampler, "euler"))
      assert.isFalse(accepts(sampler, "ddim"))
      assert.isTrue(accepts(inputOf(ImageScaleBy, "sharpen").spec, true))
      assert.isFalse(accepts(inputOf(KSampler, "model").spec, ["4", 0]))
      assert.isFalse(NodeSpec.takesValue(inputOf(KSampler, "model").spec))
    })
  )

  it.effect("takes a seed past 2^53, as the editor sends it and ComfyUI's int() reads it", () =>
    Effect.gen(function* () {
      const { KSampler } = yield* specs
      const seed = inputOf(KSampler, "seed").spec
      assert.isTrue(accepts(seed, 2 ** 53 + 2))
      assert.isTrue(accepts(seed, 2 ** 60))
      assert.isFalse(accepts(seed, 2 ** 65))
      assert.isFalse(accepts(seed, -1))
      assert.isFalse(accepts(seed, 0.5))
      assert.isFalse(accepts(seed, Infinity))
    })
  )

  it("takes a list of a MultiCombo's choices, as a prompt holds it", () => {
    // As ComfyUI declares a MultiCombo, and the plain Combo every V3 class's choice list is.
    const tags = NodeSpec.inputSlot(
      "tags",
      ["COMBO", { options: ["a", "b", "c"], multiselect: true, multi_select: {} }],
      true
    )
    const tag = NodeSpec.inputSlot("tag", ["COMBO", { options: ["a", "b", "c"], multiselect: false }], true)
    assert.deepStrictEqual(decoded(tags.spec, "a"), Option.some("a"))
    assert.deepStrictEqual(decoded(tags.spec, ["a", "c"]), Option.some({ __value__: ["a", "c"] }))
    assert.deepStrictEqual(decoded(tags.spec, { __value__: [] }), Option.some({ __value__: [] }))
    assert.isTrue(Option.isNone(decoded(tags.spec, ["a", "d"])))
    assert.isTrue(Option.isNone(decoded(tags.spec, "d")))
    assert.deepStrictEqual(decoded(tag.spec, "a"), Option.some("a"))
    assert.isTrue(Option.isNone(decoded(tag.spec, ["a"])))
  })

  it("says an input takes a value exactly when it has a schema for one", () => {
    // Keyed by tag, so a new kind of input does not type-check until it is listed here.
    const examples: { readonly [Tag in NodeSpec.InputSpec["_tag"]]: ReadonlyArray<NodeSpec.InputSpec> } = {
      Link: [NodeSpec.InputSpec.cases.Link.make({ types: ["MODEL"] })],
      Int: [NodeSpec.InputSpec.cases.Int.make({ min: 1, control: true })],
      Float: [NodeSpec.InputSpec.cases.Float.make({ control: false })],
      String: [NodeSpec.InputSpec.cases.String.make({ multiline: true, dynamicPrompts: true })],
      Boolean: [NodeSpec.InputSpec.cases.Boolean.make({})],
      Combo: [
        NodeSpec.InputSpec.cases.Combo.make({ options: ["a", 2], control: false }),
        NodeSpec.InputSpec.cases.Combo.make({ options: [], control: false })
      ],
      DynamicCombo: [
        NodeSpec.InputSpec.cases.DynamicCombo.make({ options: [{ key: "auto", required: {}, optional: {} }] })
      ],
      DynamicGroup: [
        NodeSpec.InputSpec.cases.DynamicGroup.make({ min: 1, max: 20, required: { strength: ["FLOAT"] }, optional: {} })
      ],
      Autogrow: [
        NodeSpec.InputSpec.cases.Autogrow.make({
          names: NodeSpec.AutogrowNames.cases.Names.make({ names: ["a"] }),
          min: 0,
          template: ["FLOAT"],
          required: true
        })
      ],
      Dynamic: [NodeSpec.InputSpec.cases.Dynamic.make({ type: "COMFY_DYNAMICSLOT_V3" })],
      Opaque: [NodeSpec.InputSpec.cases.Opaque.make({ type: "WEIRD" })]
    }
    for (const [kind, kindSpecs] of Record.toEntries(examples)) {
      for (const spec of kindSpecs) {
        assert.strictEqual(NodeSpec.takesValue(spec), Option.isSome(NodeSpec.valueSchema(spec)), kind)
      }
    }
  })

  it.effect("reads typed text by the input's type, leaving what does not fit for the check", () =>
    Effect.gen(function* () {
      const { ImageScaleBy, KSampler } = yield* specs
      assert.strictEqual(NodeSpec.fromText(inputOf(KSampler, "steps").spec, "30"), 30)
      assert.strictEqual(NodeSpec.fromText(inputOf(KSampler, "cfg").spec, "7.5"), 7.5)
      assert.strictEqual(NodeSpec.fromText(inputOf(KSampler, "steps").spec, "many"), "many")
      assert.strictEqual(NodeSpec.fromText(inputOf(KSampler, "steps").spec, ""), "")
      assert.strictEqual(NodeSpec.fromText(inputOf(ImageScaleBy, "sharpen").spec, "true"), true)
      assert.strictEqual(NodeSpec.fromText(inputOf(ImageScaleBy, "sharpen").spec, "yes"), "yes")
      assert.strictEqual(NodeSpec.fromText(inputOf(KSampler, "sampler_name").spec, "euler"), "euler")
      assert.strictEqual(
        NodeSpec.fromText(NodeSpec.InputSpec.cases.Combo.make({ options: [1, 2], control: false }), "2"),
        2
      )
      assert.strictEqual(
        NodeSpec.fromText(NodeSpec.InputSpec.cases.String.make({ multiline: true, dynamicPrompts: false }), "007"),
        "007"
      )
    })
  )

  it.effect("reads a number only from decimal text", () =>
    Effect.gen(function* () {
      const { KSampler } = yield* specs
      const seed = inputOf(KSampler, "seed").spec
      const cfg = inputOf(KSampler, "cfg").spec
      for (const [text, value] of [
        ["7", 7],
        ["-3", -3],
        ["+3", 3],
        ["007", 7],
        ["7.5", 7.5],
        [".5", 0.5],
        ["1e3", 1000],
        ["1E-4", 0.0001]
      ] as const) {
        assert.strictEqual(NodeSpec.fromText(cfg, text), value, text)
      }
      // `Number()`, which `Schema.FiniteFromString` reads text with, takes each of these as a number.
      // They stay text, for the input's check to report.
      for (const text of ["0x10", "0b11", "0o7", " 12 ", "12\n", "5."]) {
        assert.strictEqual(NodeSpec.fromText(seed, text), text, `[${text}]`)
        assert.isFalse(accepts(seed, NodeSpec.fromText(seed, text)), `[${text}]`)
      }
      // These were never read as numbers: blank text, and what `Number()` reads as NaN or Infinity.
      for (const text of ["", " ", "1_000", "Infinity", "1e999", "-", "."]) {
        assert.strictEqual(NodeSpec.fromText(seed, text), text, `[${text}]`)
        assert.isFalse(accepts(seed, NodeSpec.fromText(seed, text)), `[${text}]`)
      }
    })
  )

  it.effect("reads a number from the same text as a number flag of RpcCli", () =>
    Effect.gen(function* () {
      const { KSampler } = yield* specs
      const cfg = inputOf(KSampler, "cfg").spec
      for (const text of [
        "7",
        "-3",
        "+3",
        ".5",
        "5.",
        "1e3",
        "0x10",
        " 12 ",
        "",
        "1_000",
        "Infinity",
        "NaN",
        "1e999"
      ]) {
        assert.deepStrictEqual(
          NodeSpec.fromText(cfg, text),
          Result.getOrElse(decodeFlag(text), () => text),
          `[${text}]`
        )
      }
    })
  )
})
