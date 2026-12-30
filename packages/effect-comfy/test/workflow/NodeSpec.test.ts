/**
 * ComfyUI's node definitions, as every form ComfyUI has for them is read, and
 * the checks and texts of the values their inputs take. The definitions are of
 * ComfyUI's own classes where one has the form, and made up where none does.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, Result, Schema } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { NodeSpec } from "../../src/workflow/index.ts"

const { InputSpec } = NodeSpec

const slotOf = (name: string, raw: unknown) => NodeSpec.inputSlot(name, raw, true)

const plain = { default: undefined, min: undefined, max: undefined, step: undefined, control: false }
const choices = { default: undefined, upload: undefined, control: false }

// A definition as ComfyUI sends it, of a class with nothing but what `given` says.
const definitionOf = (given: Readonly<Record<string, unknown>>) =>
  Effect.orDie(Schema.decodeEffect(NodeSpec.NodeDefinition)({ name: "Example", input: {}, output: [], ...given }))

const classOf = (given: Readonly<Record<string, unknown>>, classType = "Example") =>
  Effect.map(definitionOf(given), (definition) => NodeSpec.fromDefinition(classType, definition))

const samples = Effect.map(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo), (info) =>
  NodeSpec.fromObjectInfo(info)
)

// -----------------------------------------------------------------------------
// One input
// -----------------------------------------------------------------------------

describe("NodeSpec.inputSlot", () => {
  it.each<readonly [what: string, name: string, raw: unknown, spec: object]>([
    [
      "an integer with its range",
      "steps",
      ["INT", { default: 20, min: 1, max: 10000, step: 1 }],
      { _tag: "Int", default: 20, min: 1, max: 10000, step: 1, control: false }
    ],
    ["a number that says nothing more", "cfg", ["FLOAT"], { _tag: "Float", ...plain }],
    [
      "a number whose class sets nothing, as a V3 one sends it",
      "cfg",
      ["FLOAT", { default: null, min: null, max: null, step: null }],
      { _tag: "Float", ...plain }
    ],
    [
      "a prompt",
      "text",
      ["STRING", { multiline: true, dynamicPrompts: true }],
      { _tag: "String", default: undefined, multiline: true, dynamicPrompts: true }
    ],
    ["a switch", "tiled", ["BOOLEAN", { default: true }], { _tag: "Boolean", default: true }],
    ["a default of another type, as none", "steps", ["INT", { default: "20" }], { _tag: "Int", ...plain }],
    [
      "choices as older classes list them, numbers among them",
      "batch",
      [["auto", 1, 2], { default: 2 }],
      { _tag: "Combo", options: ["auto", 1, 2], ...choices, default: 2 }
    ],
    [
      "choices as newer classes list them",
      "sampler_name",
      ["COMBO", { options: ["euler", "heun"], multiselect: false }],
      { _tag: "Combo", options: ["euler", "heun"], ...choices }
    ],
    [
      "a MultiCombo",
      "tags",
      ["COMBO", { options: ["a", "b"], multiselect: true, multi_select: {} }],
      { _tag: "Combo", options: ["a", "b"], ...choices, multiselect: true }
    ],
    // LTXVEmptyLatentAudio's frame_rate, and Painter's mask, whose widget is the editor's own.
    [
      "several types with the widget of one",
      "frame_rate",
      ["FLOAT,INT", { default: 25, widgetType: "FLOAT", min: 1 }],
      { _tag: "Float", ...plain, default: 25, min: 1 }
    ],
    [
      "a type drawn with a widget of the editor's own",
      "mask",
      ["STRING", { widgetType: "PAINTER", default: "" }],
      { _tag: "String", default: "", multiline: false, dynamicPrompts: false }
    ],
    ["a link", "model", ["MODEL", {}], { _tag: "Link", types: ["MODEL"] }],
    ["a link of several types", "either", ["IMAGE, MASK"], { _tag: "Link", types: ["IMAGE", "MASK"] }],
    ["a link of any type", "anything", ["*"], { _tag: "Link", types: ["*"] }],
    [
      "a color, whose type could be a link's",
      "color",
      ["COLOR", { default: "#ffffff" }],
      { _tag: "Link", types: ["COLOR"], default: "#ffffff" }
    ],
    ["a box with no default", "box", ["BOUNDING_BOX", { default: null }], { _tag: "Link", types: ["BOUNDING_BOX"] }],
    // ResizeImageMaskNode's input.
    [
      "a link that must be of the same type as another",
      "input",
      ["COMFY_MATCHTYPE_V3", { template: { template_id: "input_type", allowed_types: "IMAGE,MASK" } }],
      { _tag: "Link", types: ["IMAGE", "MASK"] }
    ],
    [
      "such a link with no types",
      "input",
      ["COMFY_MATCHTYPE_V3", { template: { template_id: "any", allowed_types: "" } }],
      { _tag: "Link", types: ["*"] }
    ],
    ["such a link with no template", "input", ["COMFY_MATCHTYPE_V3", {}], { _tag: "Link", types: ["*"] }],
    [
      "a dynamic input of a kind it does not know",
      "slot",
      ["COMFY_DYNAMICSLOT_V3", { inputs: {} }],
      { _tag: "Dynamic", type: "COMFY_DYNAMICSLOT_V3" }
    ],
    [
      "a DynamicGroup without a template",
      "rows",
      ["COMFY_DYNAMICGROUP_V3", {}],
      { _tag: "Dynamic", type: "COMFY_DYNAMICGROUP_V3" }
    ],
    [
      "an Autogrow that does not say how it names its copies",
      "images",
      ["COMFY_AUTOGROW_V3", { template: { input: { required: { x: ["INT"] } }, min: 0 } }],
      { _tag: "Dynamic", type: "COMFY_AUTOGROW_V3" }
    ],
    [
      "an Autogrow of nothing",
      "images",
      ["COMFY_AUTOGROW_V3", { template: { input: { required: {}, optional: {} }, prefix: "p", max: 3, min: 0 } }],
      { _tag: "Dynamic", type: "COMFY_AUTOGROW_V3" }
    ],
    // Python lets a custom node give any option anything.
    [
      "a bound that is no number as none, and the other bound",
      "steps",
      ["INT", { min: "low", max: 9 }],
      { _tag: "Int", ...plain, max: 9 }
    ],
    [
      "options turned on by a number and a text",
      "text",
      ["STRING", { multiline: 1, dynamicPrompts: "true" }],
      { _tag: "String", default: undefined, multiline: true, dynamicPrompts: true }
    ],
    [
      "choices of True, False and None",
      "on",
      [[true, false, null], { default: true }],
      { _tag: "Combo", options: [true, false, null], ...choices, default: true }
    ],
    // ComfyUI takes the object itself as the value.
    [
      "choices with an object among them",
      "on",
      [["a", { content: "b", image: null }]],
      { _tag: "Opaque", type: "unknown" }
    ],
    [
      "an input with more after its options",
      "tiled",
      ["BOOLEAN", { default: true }, "a note"],
      { _tag: "Boolean", default: true }
    ],
    ["options that are no object, as none", "cfg", ["FLOAT", "a note"], { _tag: "Float", ...plain }],
    ["what is no input at all", "odd", 42, { _tag: "Opaque", type: "unknown" }]
  ])("reads %s", (_, name, raw, spec) => {
    assert.deepStrictEqual<object>(slotOf(name, raw).spec, spec)
  })

  // PrimitiveInt's value is `"fixed"`, and most seeds are `true`.
  it.each<readonly [name: string, option: unknown, starts: NodeSpec.ControlMode | undefined]>([
    ["value", "fixed", "fixed"],
    ["value", "increment", "increment"],
    ["value", true, "randomize"],
    ["value", undefined, undefined],
    ["value", "", undefined],
    // Any other text is the widget's name, in a group node.
    ["value", "seed control", "randomize"],
    ["seed", undefined, "randomize"],
    ["noise_seed", null, "randomize"],
    ["seed", false, undefined],
    ["value", 1, "randomize"],
    ["seed", 0, undefined],
    ["seed", "", undefined]
  ])("starts the control widget of %s given %j at %s", (name, option, starts) => {
    const { spec } = slotOf(name, ["INT", { control_after_generate: option }])
    assert.deepStrictEqual<object>(
      spec,
      starts === undefined ? { _tag: "Int", ...plain } : { _tag: "Int", ...plain, control: true, controlMode: starts }
    )
  })

  it.each<readonly [option: Readonly<Record<string, unknown>>, kind: NodeSpec.UploadKind | undefined]>([
    [{ image_upload: true }, "image"],
    [{ animated_image_upload: true }, "image"],
    [{ video_upload: true }, "video"],
    [{ audio_upload: true }, "audio"],
    [{ file_upload: true }, "model"],
    [{ image_upload: false, video_upload: null }, undefined]
  ])("reads the kind of file that %j uploads: %s", (option, kind) => {
    const { spec } = slotOf("file", ["COMBO", { options: ["a"], ...option }])
    assert.deepStrictEqual<object>(spec, { _tag: "Combo", options: ["a"], ...choices, upload: kind })
  })

  const route = "/internal/files/output"

  it.each<readonly [remote: unknown, read: NodeSpec.RemoteChoices | undefined]>([
    [
      { route, refresh_button: true },
      { route, refreshButton: true }
    ],
    [
      { route, refresh_button: null },
      { route, refreshButton: false }
    ],
    [{ route }, { route, refreshButton: false }],
    [{ refresh_button: true }, undefined],
    ["/files", undefined]
  ])("reads where the editor asks for choices, from %j", (remote, read) => {
    const { spec } = slotOf("file", ["COMBO", { remote }])
    assert.deepStrictEqual<object>(spec, {
      _tag: "Combo",
      options: [],
      ...choices,
      ...(read === undefined ? {} : { remote: read })
    })
  })

  // KSampler's seed goes to 2^64 - 1, which JSON reads as 2^64.
  it("reads a bound past 2^53 as the nearest number within it", () => {
    const { spec: seed } = slotOf("offset", ["INT", { min: -(2 ** 64), max: 2 ** 64 }])
    assert.deepStrictEqual<object>(seed, { _tag: "Int", ...plain, min: -(2 ** 64 - 2048), max: 2 ** 64 - 2048 })
    const { spec: exact } = slotOf("offset", ["FLOAT", { max: Number.MAX_SAFE_INTEGER }])
    assert.deepStrictEqual<object>(exact, { _tag: "Float", ...plain, max: Number.MAX_SAFE_INTEGER })
  })

  it.each<readonly [what: string, raw: unknown, shown: object]>([
    ["nothing", ["INT", { min: 1 }], {}],
    ["a tooltip", ["INT", { tooltip: "How many" }], { tooltip: "How many" }],
    [
      "a tooltip on an input that adds others",
      ["COMFY_DYNAMICCOMBO_V3", { options: [], tooltip: "Which" }],
      { tooltip: "Which" }
    ],
    [
      "a slider",
      ["FLOAT", { display_name: "Strength", display: "slider" }],
      { display: { label: "Strength", widget: "slider" } }
    ],
    [
      "a gradient",
      ["FLOAT", { display: "gradientslider", gradient_stops: [{ offset: 0, color: [0, 128, 255] }] }],
      { display: { widget: "gradientslider", stops: [{ offset: 0, color: [0, 128, 255] }] } }
    ],
    [
      "a toggle under the advanced ones",
      ["BOOLEAN", { label_on: "tiled", label_off: "whole", advanced: true }],
      { display: { on: "tiled", off: "whole", advanced: true } }
    ],
    ["a hidden widget", ["STRING", { hidden: true }], { display: { hidden: true } }],
    ["a text box", ["STRING", { placeholder: "What to draw" }], { display: { placeholder: "What to draw" } }],
    ["a name for its rows", ["COMFY_DYNAMICGROUP_V3", { group_name: "LoRA" }], { display: { row: "LoRA" } }],
    [
      "what a V3 class sends that sets none of it",
      ["INT", { tooltip: null, display_name: null, display: null, placeholder: null, hidden: false, advanced: null }],
      {}
    ],
    ["a widget that is never linked", ["COLOR", { socketless: true }], { socketless: true }]
  ])("keeps how the editor shows an input: %s", (_, raw, shown) => {
    const { display, socketless, tooltip } = slotOf("x", raw)
    const none = { display: undefined, socketless: undefined, tooltip: undefined }
    assert.deepStrictEqual<object>({ display, socketless, tooltip }, { ...none, ...shown })
  })

  // LTXVEmptyLatentAudio's frame_rate, and Painter's mask, whose widget is the editor's own.
  it.each<readonly [type: string, widgetType: string | undefined, socketType: string]>([
    ["FLOAT,INT", "FLOAT", "FLOAT,INT"],
    ["STRING", "PAINTER", "STRING"],
    ["FLOAT", "FLOAT", "FLOAT"],
    ["FLOAT", undefined, "FLOAT"]
  ])("links to an input of type %s drawn as %s what is %s", (type, widgetType, socketType) => {
    const slot = slotOf("x", [type, { widgetType }])
    assert.strictEqual(slot.widgetType, widgetType)
    assert.strictEqual(NodeSpec.socketType(slot), socketType)
  })

  it.each<readonly [what: string, options: object, required: boolean, forced: boolean]>([
    ["says so", { forceInput: true }, true, true],
    ["is optional and starts as one", { defaultInput: true }, false, true],
    ["is required, whatever it starts as", { defaultInput: true }, true, false],
    ["says nothing", {}, false, false]
  ])("shows a value as a socket when the class %s: %j", (_, options, required, forced) => {
    assert.strictEqual(NodeSpec.inputSlot("x", ["FLOAT", options], required).forceInput, forced)
  })

  it("reads an input whose tooltip or label is no text", () => {
    const odd = slotOf("x", ["INT", { default: 3, tooltip: ["Steps"], display_name: 3, advanced: true }])
    assert.deepStrictEqual<object>(odd.spec, { _tag: "Int", ...plain, default: 3 })
    assert.isUndefined(odd.tooltip)
    assert.deepStrictEqual(odd.display, { advanced: true })
  })
})

// -----------------------------------------------------------------------------
// The inputs an input adds
// -----------------------------------------------------------------------------

// The inputs that one holding `value` adds: the name of each, whether it is required, and what it is called.
const added = (slot: NodeSpec.InputSlot, value: unknown) =>
  Array.map(NodeSpec.expandedInputs(slot, value), ({ display, name, required }) => [name, required, display?.label])

const groupOf = (options: object) => slotOf("loras", ["COMFY_DYNAMICGROUP_V3", options])

// Row `index` of LoadLoraModel's loras, as `added` gives it.
const row = (index: number) => [
  [`loras.${index}.lora_name`, true, `LoRA #${index + 1} lora_name`],
  [`loras.${index}.strength`, true, `LoRA #${index + 1} strength`],
  [`loras.${index}.enabled`, false, `LoRA #${index + 1} On`]
]

const growing = (template: object) => slotOf("images", ["COMFY_AUTOGROW_V3", { template }])

describe("NodeSpec.expandedInputs", () => {
  describe("of a DynamicCombo", () => {
    const size = ["COMBO", { options: ["1K"], display_name: "how large", advanced: true }]
    const engine = slotOf("engine", [
      "COMFY_DYNAMICCOMBO_V3",
      { options: [{ key: "pro", inputs: { required: { size }, optional: { seed: ["INT"] } } }, { key: "fast" }] }
    ])

    // The editor calls them by their own name there, whatever the class says.
    it.each<readonly [value: unknown, added: ReadonlyArray<unknown>]>([
      [
        "pro",
        [
          ["engine.size", true, "size"],
          ["engine.seed", false, "seed"]
        ]
      ],
      ["fast", []],
      ["other", []],
      [undefined, []]
    ])("for %j are its option's, named under it", (value, expected) => {
      assert.deepStrictEqual(added(engine, value), expected)
    })

    it("keep the rest of how they are shown", () => {
      assert.deepStrictEqual(NodeSpec.expandedInputs(engine, "pro")[0]?.display, { label: "size", advanced: true })
    })
  })

  describe("of a DynamicGroup", () => {
    // LoadLoraModel's loras, with an optional field added.
    const fields = {
      required: { lora_name: ["COMBO", { options: [] }], strength: ["FLOAT", { default: 1 }] },
      optional: { enabled: ["BOOLEAN", { display_name: "On" }] }
    }
    const loras = groupOf({ template: fields, min: 1, max: 20, group_name: "LoRA" })
    it.each<readonly [what: string, count: unknown, rows: number]>([
      ["two rows", 2, 2],
      ["the whole part of a count", 2.9, 2],
      ["the least it takes, for fewer", 0, 1],
      ["the least it takes, for no number", "2", 1],
      ["the least it takes, for nothing", undefined, 1]
    ])("are the fields of %s", (_, count, rows) => {
      assert.deepStrictEqual(added(loras, count), Array.flatten(Array.makeBy(rows, (index) => row(index))))
    })

    it("are none, of 20 rows at most, when the class does not say", () => {
      const group = groupOf({ template: fields })
      assert.deepStrictEqual<object>(group.spec, { _tag: "DynamicGroup", min: 0, max: 20, ...fields })
      assert.deepStrictEqual(added(group, undefined), [])
      assert.strictEqual(NodeSpec.expandedInputs(group, 1)[0]?.display?.label, "loras #1 lora_name")
    })

    // It refuses to load more: 256 rows, or 4,096 widgets, 3 a field and 1 a row.
    it("are no more than the editor holds", () => {
      const wide = Record.fromEntries(Array.makeBy(100, (index) => [`f${index}`, ["INT"]] as const))
      assert.lengthOf(NodeSpec.expandedInputs(loras, 1e9), 256 * 3)
      assert.lengthOf(NodeSpec.expandedInputs(groupOf({ template: { required: wide } }), 1e9), 13 * 100)
    })
  })

  describe("of an Autogrow", () => {
    const image = ["IMAGE", { display_name: "a picture" }]
    it.each<readonly [what: string, template: object, added: ReadonlyArray<unknown>]>([
      // BatchImagesNode's images, up to 3.
      [
        "are numbered, the first of them required",
        { input: { required: { image } }, prefix: "image", min: 2, max: 3 },
        [
          ["images.image0", true, "image0"],
          ["images.image1", true, "image1"],
          ["images.image2", false, "image2"]
        ]
      ],
      // StringFormat's values.
      [
        "are named from its list, a prefix or not",
        { input: { required: { image } }, names: ["a", "b"], prefix: "p", max: 3, min: 0 },
        [
          ["images.a", false, "a"],
          ["images.b", false, "b"]
        ]
      ],
      // ReferenceMultiLatent's images.
      [
        "are never required of an optional template",
        { input: { required: {}, optional: { image } }, prefix: "image_", min: 1, max: 2 },
        [
          ["images.image_0", false, "image_0"],
          ["images.image_1", false, "image_1"]
        ]
      ]
    ])("%s", (_, template, expected) => {
      assert.deepStrictEqual(added(growing(template), undefined), expected)
    })

    it("are each what its template says", () => {
      const value = ["FLOAT", { default: 0, forceInput: true }]
      const [first] = NodeSpec.expandedInputs(
        growing({ input: { required: { value } }, names: ["a"], min: 0 }),
        undefined
      )
      assert.deepStrictEqual<object | undefined>(first?.spec, { _tag: "Float", ...plain, default: 0 })
      assert.isTrue(first?.forceInput)
    })
  })

  it("of any other input are none", () => {
    assert.deepStrictEqual(NodeSpec.expandedInputs(slotOf("steps", ["INT"]), 3), [])
    assert.deepStrictEqual(NodeSpec.expandedInputs(slotOf("rows", ["COMFY_DYNAMICGROUP_V3", {}]), 3), [])
  })
})

// -----------------------------------------------------------------------------
// One class
// -----------------------------------------------------------------------------

const matching = (template_id: string, allowed_types: string) => [
  "COMFY_MATCHTYPE_V3",
  { template: { template_id, allowed_types } }
]

describe("NodeSpec.fromDefinition", () => {
  // ComfyUI copies each of these from a custom node's class without a look at it.
  it.effect.each<readonly [field: string, python: string, sent: unknown]>([
    ["description", 'DESCRIPTION = ("text",)', ["text"]],
    ["display_name", "a name that is no text", 7],
    ["category", 'CATEGORY = ("loaders",)', ["loaders"]],
    ["python_module", "a module that is no text", {}],
    ["output_node", 'OUTPUT_NODE = "yes"', "yes"],
    ["api_node", "API_NODE = 1", 1],
    ["deprecated", 'DEPRECATED = "use Other"', "use Other"],
    ["output_name", 'RETURN_NAMES = ("image")', "image"],
    ["output_is_list", "OUTPUT_IS_LIST = (False)", false],
    ["output_is_list", "OUTPUT_IS_LIST = (0, 1)", [0, 1]],
    ["output_matchtypes", "types that are no texts", [3]]
  ])("reads a class as if it did not say its %s, for %s", ([field, , sent]) =>
    Effect.gen(function* () {
      const said = { input: { required: { image: ["IMAGE"] } }, output: ["IMAGE"] }
      assert.deepStrictEqual(yield* classOf({ ...said, [field]: sent }), yield* classOf(said))
    })
  )

  // `NODE_CLASS_MAPPINGS = {5: Odd}` and `{"required": {"text": ..., 1: ...}}`: JSON has both as text where they are keys.
  it.effect("reads a class and an input that are named by a number", () =>
    Effect.gen(function* () {
      const answer = { Good: { name: "Good", input: {}, output: [] }, "5": { name: 5, output: [] } }
      const input = { required: { "1": ["INT"], text: ["STRING"] } }
      const info = yield* Schema.decodeEffect(NodeSpec.ObjectInfo)({
        ...answer,
        "5": { ...answer["5"], input, input_order: { required: ["text", 1] } }
      })
      const { "5": odd, Good } = NodeSpec.fromObjectInfo(info)
      assert.strictEqual(Good?.displayName, "Good")
      assert.strictEqual(odd?.displayName, "5")
      assert.deepStrictEqual(
        Array.map(odd?.inputs ?? [], ({ name }) => name),
        ["text", "1"]
      )
    })
  )

  it.effect("reads the infinity and the NaN that Python writes in a saved answer as null", () =>
    Effect.gen(function* () {
      const saved =
        '{"Odd": {"name": "Odd", "input": {"required": {"strength": ["FLOAT", {"default": NaN, "max": Infinity}]}}, "output": []}}'
      assert.deepStrictEqual(
        yield* Schema.decodeEffect(NodeSpec.ObjectInfoFromJson)(saved),
        yield* Schema.decodeEffect(NodeSpec.ObjectInfo)({
          Odd: { name: "Odd", input: { required: { strength: ["FLOAT", { default: null, max: null }] } }, output: [] }
        })
      )
    })
  )

  it.effect("reads outputs that are no list as none", () =>
    Effect.gen(function* () {
      const { outputs } = yield* classOf({ output: "IMAGE", output_name: "image" })
      assert.deepStrictEqual(outputs, [])
    })
  )

  it.effect("lists inputs as the editor does: the required ones first, each group in ComfyUI's order", () =>
    Effect.gen(function* () {
      const { hidden, inputs } = yield* classOf({
        input: {
          required: { b: ["INT"], a: ["INT"], later: ["INT"] },
          optional: { d: ["INT"], c: ["INT"] },
          hidden: { prompt: "PROMPT", unique_id: "UNIQUE_ID" }
        },
        input_order: { required: ["a", "gone", "b"], optional: ["c", "d"], hidden: ["prompt"] }
      })
      assert.deepStrictEqual(
        Array.map(inputs, ({ name, required }) => [name, required]),
        [
          ["a", true],
          ["b", true],
          ["later", true],
          ["c", false],
          ["d", false]
        ]
      )
      assert.deepStrictEqual(hidden, ["prompt", "unique_id"])
    })
  )

  it.effect.each<readonly [what: string, given: Readonly<Record<string, unknown>>, read: object]>([
    ["nothing", {}, { displayName: "Example", description: undefined, module: "nodes", outputNode: false }],
    [
      "nothing, as a V3 class says it",
      {
        display_name: null,
        description: null,
        python_module: null,
        output_node: null,
        api_node: null,
        deprecated: null
      },
      { displayName: "Example", description: undefined, module: "nodes", outputNode: false }
    ],
    [
      "everything",
      {
        display_name: "An example",
        description: "Shows",
        python_module: "comfy_extras.nodes_images",
        output_node: true,
        api_node: true,
        deprecated: true
      },
      {
        displayName: "An example",
        description: "Shows",
        module: "comfy_extras.nodes_images",
        outputNode: true,
        apiNode: true,
        deprecated: true
      }
    ]
  ])("reads what a class says of itself: %s", ([, given, read]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual<object>(yield* classOf(given), {
        classType: "Example",
        inputs: [],
        hidden: [],
        outputs: [],
        ...read
      })
    })
  )

  it.effect.each<readonly [what: string, given: Readonly<Record<string, unknown>>, outputs: ReadonlyArray<unknown>]>([
    [
      "names and which are lists, by their place",
      { output: ["IMAGE", "INT", "MASK"], output_name: ["images"], output_is_list: [true, null] },
      [
        { name: "images", type: "IMAGE", isList: true },
        { name: "INT", type: "INT", isList: false },
        { name: "MASK", type: "MASK", isList: false }
      ]
    ],
    // A class without RETURN_NAMES: ComfyUI sends its types as the names.
    [
      "a list of choices, which is no name",
      { output: [["euler", "heun"], "MODEL"], output_name: [["euler", "heun"], "MODEL"] },
      [
        { name: "COMBO", type: "COMBO", isList: false },
        { name: "MODEL", type: "MODEL", isList: false }
      ]
    ]
  ])("reads an output's name and type: %s", ([, given, outputs]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual<ReadonlyArray<unknown>>((yield* classOf(given)).outputs, outputs)
    })
  )

  describe("of an output that has the type of what its node is given", () => {
    const picture = { mask: matching("other", "MASK"), image: matching("it", "IMAGE,MASK") }
    const held = { required: { image: matching("it", "IMAGE,MASK") } }

    it.effect.each<
      readonly [
        what: string,
        template: string | null,
        inputs: Readonly<Record<string, unknown>>,
        allowed: ReadonlyArray<string> | undefined
      ]
    >([
      ["the types its input takes", "it", picture, ["IMAGE", "MASK"]],
      [
        "those of an input that an Autogrow copies",
        "it",
        { images: ["COMFY_AUTOGROW_V3", { template: { input: held, prefix: "image", min: 1, max: 9 } }] },
        ["IMAGE", "MASK"]
      ],
      [
        "those of a field of a group",
        "it",
        { rows: ["COMFY_DYNAMICGROUP_V3", { template: held, min: 1 }] },
        ["IMAGE", "MASK"]
      ],
      [
        "those of an option's input",
        "it",
        { mode: ["COMFY_DYNAMICCOMBO_V3", { options: [{ key: "none" }, { key: "one", inputs: held }] }] },
        ["IMAGE", "MASK"]
      ],
      // ComfySwitchNode.
      ["none in particular when its input takes any", "it", { on_true: matching("it", "*") }, undefined],
      ["none in particular when no input has its template", "gone", picture, undefined],
      ["none in particular when the class names no template", null, picture, undefined]
    ])("says %s", ([, template, inputs, allowed]) =>
      Effect.gen(function* () {
        const { outputs } = yield* classOf({
          input: { required: { size: ["INT", {}] }, optional: inputs },
          output: ["COMFY_MATCHTYPE_V3", "INT"],
          output_matchtypes: [template, null]
        })
        assert.deepStrictEqual<ReadonlyArray<unknown>>(outputs, [
          {
            name: "COMFY_MATCHTYPE_V3",
            type: "*",
            ...(allowed === undefined ? {} : { allowedTypes: allowed }),
            isList: false
          },
          { name: "INT", type: "INT", isList: false }
        ])
      })
    )
  })

  it.effect.each<readonly [classType: string, input: string, marks: object]>([
    ["VAELoader", "vae_name", { files: true }],
    ["TrainLoraNode", "existing_lora", { files: true }],
    ["LoadLatent", "latent", { unlisted: "inputFile" }],
    ["CustomCombo", "choice", { unlisted: "any" }],
    ["SelectModelDevice", "device", { unlisted: "any" }],
    ["SelectCLIPDevice", "device", { unlisted: "any" }],
    ["SelectVAEDevice", "device", { unlisted: "any" }],
    ["ModelAttentionBackend", "attention", { unlisted: "any" }],
    ["Example", "device", {}]
  ])("knows what %s does with its %s that the definition does not say", ([classType, input, marks]) =>
    Effect.gen(function* () {
      const choice = ["COMBO", { options: ["a"] }]
      const { inputs } = yield* classOf({ input: { required: { [input]: choice, other: choice } } }, classType)
      assert.deepStrictEqual<ReadonlyArray<unknown>>(
        Array.map(inputs, ({ spec }) => spec),
        [
          { _tag: "Combo", options: ["a"], ...choices, ...marks },
          { _tag: "Combo", options: ["a"], ...choices }
        ]
      )
    })
  )
})

// -----------------------------------------------------------------------------
// Values
// -----------------------------------------------------------------------------

describe("NodeSpec.valueSchema", () => {
  const combo = InputSpec.cases.Combo.make({ options: ["a", "b", 2], control: false })
  const gpu = InputSpec.cases.Combo.make({ options: ["default", "cpu"], control: false, unlisted: "any" })

  it.each<
    readonly [what: string, spec: NodeSpec.InputSpec, takes: ReadonlyArray<unknown>, refuses: ReadonlyArray<unknown>]
  >([
    [
      "an integer",
      InputSpec.cases.Int.make({ min: 0, max: 2 ** 64 - 2048, control: true }),
      // As the editor sends a seed past 2^53, and ComfyUI's `int()` reads it.
      [0, 30, 2 ** 53 + 2, 2 ** 64 - 2048],
      [-1, 2 ** 64, 2.5, Infinity, "30", true, null]
    ],
    ["a number", InputSpec.cases.Float.make({ min: 0, max: 1, control: false }), [0, 0.5, 1], [-0.1, 1.5, NaN, "1"]],
    ["a text", InputSpec.cases.String.make({ multiline: false, dynamicPrompts: false }), ["", "a cat"], [7, null]],
    ["a switch", InputSpec.cases.Boolean.make({}), [true, false], ["true", 1]],
    ["a choice", combo, ["a", 2], ["c", "2", ["a"]]],
    ["a choice its class takes others for", gpu, ["cpu", "gpu:1"], [["cpu"]]],
    [
      "an option of a DynamicCombo",
      InputSpec.cases.DynamicCombo.make({ options: [{ key: "auto", required: {}, optional: {} }] }),
      ["auto"],
      ["manual", ["1", 0]]
    ]
  ])("takes %s", (_, spec, takes, refuses) => {
    const isValue = Schema.is(Option.getOrThrow(NodeSpec.valueSchema(spec)))
    assert.deepStrictEqual(
      Array.filter(takes, (value) => !isValue(value)),
      []
    )
    assert.deepStrictEqual(
      Array.filter(refuses, (value) => isValue(value)),
      []
    )
  })

  // ComfyUI passes a lone choice on as it is, to a class that expects a list.
  it.each<readonly [given: unknown, sent: Option.Option<unknown>]>([
    [["a", "b", 2], Option.some({ __value__: ["a", "b", 2] })],
    // ComfyUI reads one text and one number as a link.
    [["a", 2], Option.none()],
    [[], Option.some({ __value__: [] })],
    ["a", Option.some({ __value__: ["a"] })],
    [{ __value__: ["b"] }, Option.some({ __value__: ["b"] })],
    [["a", "c"], Option.none()],
    ["c", Option.none()]
  ])("sends %j for a MultiCombo as the list a prompt holds", (given, sent) => {
    const several = InputSpec.cases.Combo.make({ ...combo, multiselect: true })
    const schema = Option.getOrThrow(NodeSpec.valueSchema(several))
    assert.deepStrictEqual(Schema.decodeUnknownOption(schema)(given), sent)
  })

  it.each<readonly [types: ReadonlyArray<string>, given: unknown, sent: Option.Option<unknown>]>([
    [["ARRAY"], [{ type: "obj" }], Option.some({ __value__: [{ type: "obj" }] })],
    [["ARRAY"], [], Option.some({ __value__: [] })],
    [["ARRAY"], { __value__: ["cat"] }, Option.some({ __value__: ["cat"] })],
    [["ARRAY"], ["cat", 2], Option.none()],
    [["ARRAY"], { __value__: ["cat", 2] }, Option.none()],
    [["ARRAY"], "[]", Option.none()],
    [["ARRAY"], { type: "obj" }, Option.none()],
    [["BOUNDING_BOXES"], [{ x: 1 }], Option.some({ __value__: [{ x: 1 }] })],
    [["BOUNDING_BOX", "ARRAY", "STRING"], [{ x: 1 }], Option.some({ __value__: [{ x: 1 }] })],
    [["COLORS"], ["#F5F5F0"], Option.some({ __value__: ["#F5F5F0"] })],
    [["COLORS"], [1], Option.none()]
  ])("sends %j for a link where ComfyUI takes a list", (types, given, sent) => {
    const schema = Option.getOrThrow(NodeSpec.valueSchema(InputSpec.cases.Link.make({ types })))
    assert.deepStrictEqual(Schema.decodeUnknownOption(schema)(given), sent)
  })

  it("is there exactly for an input that takes a value", () => {
    // Keyed by tag, so a new kind of input does not type-check until it is listed here.
    const examples: { readonly [Tag in NodeSpec.InputSpec["_tag"]]: NodeSpec.InputSpec } = {
      Link: InputSpec.cases.Link.make({ types: ["MODEL"] }),
      Int: InputSpec.cases.Int.make({ control: true }),
      Float: InputSpec.cases.Float.make({ control: false }),
      String: InputSpec.cases.String.make({ multiline: true, dynamicPrompts: true }),
      Boolean: InputSpec.cases.Boolean.make({}),
      Combo: InputSpec.cases.Combo.make({ options: [], control: false }),
      DynamicCombo: InputSpec.cases.DynamicCombo.make({ options: [] }),
      DynamicGroup: InputSpec.cases.DynamicGroup.make({ min: 1, max: 20, required: {}, optional: {} }),
      Autogrow: InputSpec.cases.Autogrow.make({
        names: NodeSpec.AutogrowNames.cases.Names.make({ names: ["a"] }),
        min: 0,
        template: ["FLOAT"],
        required: true
      }),
      Dynamic: InputSpec.cases.Dynamic.make({ type: "COMFY_DYNAMICSLOT_V3" }),
      Opaque: InputSpec.cases.Opaque.make({ type: "WEIRD" })
    }
    assert.deepStrictEqual(
      Record.map(examples, (spec) => Option.isSome(NodeSpec.valueSchema(spec))),
      Record.map(examples, (spec) => NodeSpec.takesValue(spec))
    )
    assert.deepStrictEqual(Record.keys(Record.filter(examples, (spec) => NodeSpec.takesValue(spec))), [
      "Int",
      "Float",
      "String",
      "Boolean",
      "Combo",
      "DynamicCombo"
    ])
    // A link of a few types takes a list too.
    const typesOf = (types: ReadonlyArray<string>) => NodeSpec.takesValue(InputSpec.cases.Link.make({ types }))
    assert.isTrue(typesOf(["ARRAY"]))
    assert.isTrue(typesOf(["BOUNDING_BOX", "ARRAY"]))
    assert.isFalse(typesOf(["BOUNDING_BOX"]))
    assert.isFalse(typesOf(["*"]))
  })
})

describe("NodeSpec.fromText", () => {
  const number = InputSpec.cases.Float.make({ control: false })

  it.each<readonly [what: string, spec: NodeSpec.InputSpec, text: string, value: unknown]>([
    ["true for a switch", InputSpec.cases.Boolean.make({}), "true", true],
    ["another word for a switch", InputSpec.cases.Boolean.make({}), "yes", "yes"],
    ["a choice that is a number", InputSpec.cases.Combo.make({ options: [1, 2], control: false }), "2", 2],
    ["a name among the choices", InputSpec.cases.Combo.make({ options: ["euler"], control: false }), "euler", "euler"],
    ["a name not among them", InputSpec.cases.Combo.make({ options: ["euler"], control: false }), "heun", "heun"],
    ["a list for one choice", InputSpec.cases.Combo.make({ options: ["a"], control: false }), '["a"]', '["a"]'],
    [
      "a list for several choices",
      InputSpec.cases.Combo.make({ options: ["a", "b"], control: false, multiselect: true }),
      '["a","b"]',
      ["a", "b"]
    ],
    ["digits for a text", InputSpec.cases.String.make({ multiline: true, dynamicPrompts: false }), "007", "007"],
    ["a list for a link that takes one", InputSpec.cases.Link.make({ types: ["ARRAY"] }), '[{"a":1}]', [{ a: 1 }]],
    [
      "a list as a prompt holds it",
      InputSpec.cases.Link.make({ types: ["ARRAY"] }),
      '{"__value__":["a"]}',
      { __value__: ["a"] }
    ],
    ["a list that is not JSON", InputSpec.cases.Link.make({ types: ["COLORS"] }), "#F5F5F0", "#F5F5F0"],
    ["JSON that is no list, for a link that takes one", InputSpec.cases.Link.make({ types: ["ARRAY"] }), "{}", "{}"],
    ["a list for a link that takes none", InputSpec.cases.Link.make({ types: ["IMAGE"] }), "[1]", "[1]"]
  ])("reads %s", (_, spec, text, value) => {
    assert.deepStrictEqual(NodeSpec.fromText(spec, text), value)
  })

  it.each<readonly [text: string, value: number]>([
    ["7", 7],
    ["-3", -3],
    ["+3", 3],
    ["007", 7],
    ["7.5", 7.5],
    [".5", 0.5],
    ["1e3", 1000],
    ["1E-4", 0.0001]
  ])("reads %j as a number", (text, value) => {
    assert.strictEqual(NodeSpec.fromText(number, text), value)
  })

  // `Number()` takes the first of these: hexadecimal, blanks, a bare point.
  it.each([
    "0x10",
    "0b11",
    "0o7",
    " 12 ",
    "12\n",
    "5.",
    "",
    " ",
    "1_000",
    "many",
    "Infinity",
    "NaN",
    "1e999",
    "-",
    "."
  ])("leaves %j as it is for a number, which its check refuses", (text) => {
    assert.strictEqual(NodeSpec.fromText(number, text), text)
    assert.isFalse(Schema.is(Option.getOrThrow(NodeSpec.valueSchema(number)))(text))
  })

  // How `RpcCli` reads a flag for a finite number field.
  const decodeFlag = Schema.decodeUnknownResult(Schema.toCodecStringTree(Schema.Finite))

  it.each(["7", "-3", "+3", ".5", "5.", "1e3", "0x10", " 12 ", "", "1_000", "Infinity", "NaN", "1e999"])(
    "reads %j as a number flag of RpcCli does",
    (text) => {
      assert.deepStrictEqual(
        NodeSpec.fromText(number, text),
        Result.getOrElse(decodeFlag(text), () => text)
      )
    }
  )
})

describe("NodeSpec.fromObjectInfo", () => {
  it.effect("reads every class the samples have, none of whose inputs it cannot read", () =>
    Effect.gen(function* () {
      const specs = yield* samples
      assert.deepStrictEqual(Record.keys(specs), Record.keys(Samples.objectInfo))
      const inputs = Array.flatMap(Record.values(specs), (spec) => spec.inputs)
      assert.isFalse(Array.some(inputs, ({ spec }) => InputSpec.guards.Opaque(spec)))
    })
  )
})
