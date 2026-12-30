/** The widgets that the editor itself gives a class, or draws for a type: what they save, and what they send. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record } from "effect"
import { EditorWorkflow, Template, WorkflowProblem } from "../../../src/workflow/index.ts"
import { classOf, type Declared, type Inputs, pack } from "../../classes.ts"
import { type Node, problemsOf, sent, shown, socket, widget, workflowOf } from "./graphs.ts"

const Problem = WorkflowProblem.WorkflowProblem

type Values = NonNullable<Node["values"]>

// ComfyUI's classes, as 0.46.4 declares them.
const customCombo: Inputs = { choice: ["COMBO", { multiselect: false, options: [] }] }
const saveGlb: Inputs = { mesh: ["MESH,FILE_3D"], filename_prefix: ["STRING", { default: "3d/ComfyUI" }] }
const load3d: Inputs = {
  model_file: ["COMBO", { options: ["none", "3d/toy.glb"], file_upload: true }],
  image: ["LOAD_3D", {}],
  width: ["INT", { default: 1024 }],
  height: ["INT", { default: 1024 }]
}

describe("The widgets that the editor adds to a class", () => {
  it.effect.each<readonly [classType: string, adds: string, required: Inputs, values: Values, sends: Inputs]>([
    ["SaveGLB", "a 3D preview, last", saveGlb, ["3d/out", ""], { filename_prefix: "3d/out", image: "" }],
    [
      "SaveGLB",
      "a 3D preview, which an older save does not have",
      saveGlb,
      ["3d/old"],
      { filename_prefix: "3d/old", image: "" }
    ],
    [
      "CustomCombo",
      "options, up to the first empty one, and where the choice is among them, whatever was saved",
      customCombo,
      ["Turbo", 0, "Quality", "Default", "Turbo", "", "stale"],
      { choice: "Turbo", index: 2, option1: "Quality", option2: "Default", option3: "Turbo", option4: "" }
    ],
    [
      "CustomCombo",
      "an empty option when there is none, and -1 for a choice that is no option",
      customCombo,
      ["gone", 1, "a", "b"],
      { choice: "gone", index: -1, option1: "a", option2: "b", option3: "" }
    ]
  ])("%s: %s", ([classType, , required, values, sends]) =>
    Effect.gen(function* () {
      const api = yield* sent(workflowOf({ 1: { type: classType, values } }), {
        [classType]: yield* classOf(classType, required)
      })
      assert.deepStrictEqual(api["1"], sends)
    })
  )

  // Its three buttons come before the viewer.
  it.effect("are refused for Load3D, whose picture only the editor can render", () =>
    Effect.gen(function* () {
      const specs = { Load3D: yield* classOf("Load3D", load3d) }
      const values = ["3d/toy.glb", "upload3dmodel", "uploadExtraResources", "clear", "", 512, 256]
      const workflow = workflowOf({ 3: { type: "Load3D", values } })
      assert.deepStrictEqual(yield* problemsOf(workflow, specs), [
        Problem.cases.QueueTimeValue.make({
          nodeId: "3",
          classType: "Load3D",
          input: "image",
          reason: "the editor renders the scene in its 3D viewer for this when it queues, which only it can do"
        })
      ])
      assert.deepStrictEqual(yield* shown(workflow, specs), {
        "3": [
          ["model_file", "3d/toy.glb", null],
          ["upload 3d model", "upload3dmodel", null],
          ["upload extra resources", "uploadExtraResources", null],
          ["clear", "clear", null],
          ["image", "", null],
          ["width", 512, null],
          ["height", 256, null]
        ]
      })
    })
  )
})

describe("A widget that the editor draws for a type", () => {
  const region = { x: 8, y: 16, width: 100, height: 200 }

  // `size` comes after the widget, so it reads another's value when one is miscounted.
  it.effect.each<readonly [widget: string, input: unknown, values: ReadonlyArray<unknown>, sends: unknown]>([
    [
      "a box saves its four numbers after it (ImageCropV2)",
      ["BOUNDING_BOX", { default: { x: 0, y: 0, width: 512, height: 512 }, socketless: true }],
      [region, 8, 16, 100, 200],
      region
    ],
    [
      "a comparison saves nothing, and sends two empty names (ImageCompare)",
      ["IMAGECOMPARE", { socketless: true }],
      [],
      { __value__: ["", ""] }
    ],
    [
      "a mask someone painted is a file (Painter)",
      ["STRING", { widgetType: "PAINTER", image_upload: true, default: "", socketless: true }],
      ["mask.png [input]"],
      "mask.png [input]"
    ],
    ["a recording is gone once the file is opened (RecordAudio)", ["AUDIO_RECORD", {}], ["old.wav", ""], ""],
    ["a color (Painter)", ["COLOR", { default: "#000000", socketless: true }], ["#ff0000"], "#ff0000"],
    [
      "a camera's view is saved and never sent (CameraAngle)",
      ["STRING", { widgetType: "CAMERA_ANGLE_VIEW", default: "", socketless: true }],
      ["front"],
      undefined
    ],
    [
      "several choices are a list, marked as no link",
      ["COMBO", { options: ["a", "b", "c"], default: ["b"], multiselect: true, multi_select: {} }],
      [["a", "c"]],
      { __value__: ["a", "c"] }
    ]
  ])("%s", ([, input, values, sends]) =>
    Effect.gen(function* () {
      const Own = yield* classOf("Own", { drawn: input, size: ["INT", { default: 64 }] })
      const api = yield* sent(workflowOf({ 1: { type: "Own", values: [...values, 32] } }), { Own })
      assert.deepStrictEqual(api["1"], { ...(sends === undefined ? {} : { drawn: sends }), size: 32 })
    })
  )

  it.effect.each<readonly [widget: string, input: unknown, sends: unknown]>([
    ["a color at its default", ["COLOR", { default: "#000000", socketless: true }], "#000000"],
    [
      "several choices at none, whatever the default",
      ["COMBO", { options: ["a", "b"], default: ["b"], multiselect: true, multi_select: {} }],
      { __value__: [] }
    ]
  ])("starts, in a file from before the class had it: %s", ([, input, sends]) =>
    Effect.gen(function* () {
      const Own = yield* classOf("Own", { drawn: input })
      const api = yield* sent(workflowOf({ 1: { type: "Own", values: [] } }), { Own })
      assert.deepStrictEqual(api["1"], { drawn: sends })
    })
  )
})

describe("An upload button", () => {
  const picture = [["a.png", "cat.png"], { image_upload: true }]
  const sound = ["COMBO", { options: ["a.wav", "b.wav"], audio_upload: true }]
  const count = ["INT", { default: 1 }]
  const declaring: Inputs = { image: picture, upload: ["IMAGEUPLOAD"], count }

  // It saves a value of its own, which no input must take.
  it.effect.each<
    readonly [where: string, required: Inputs, more: Declared, values: Readonly<Record<string, unknown>>, sends: Inputs]
  >([
    [
      "after the inputs of a class with an image",
      { image: picture, count },
      {},
      { image: "cat.png", count: 5, upload: "image" },
      { image: "cat.png", count: 5 }
    ],
    [
      "after the inputs of a class with a sound named audio",
      { audio: sound, count },
      {},
      { audio: "b.wav", count: 3, upload: "" },
      { audio: "b.wav", count: 3 }
    ],
    [
      "where the class declares it, and not once more",
      declaring,
      pack,
      { image: "cat.png", upload: "image", count: 5 },
      { image: "cat.png", count: 5 }
    ],
    [
      "nowhere for an image that can be left out",
      { count },
      { optional: { image: picture } },
      { count: 5, image: "cat.png" },
      { count: 5, image: "cat.png" }
    ],
    [
      "nowhere for a sound of another name",
      { clip: sound, count },
      {},
      { clip: "b.wav", count: 3 },
      { clip: "b.wav", count: 3 }
    ],
    [
      "nowhere for a model, as Load3D has buttons of its own",
      { model_file: ["COMBO", { options: ["none", "3d/a.glb"], file_upload: true }], count },
      {},
      { model_file: "3d/a.glb", count: 7 },
      { model_file: "3d/a.glb", count: 7 }
    ]
  ])("is %s", ([, required, more, saved, sends]) =>
    Effect.gen(function* () {
      const specs = { Own: yield* classOf("Own", required, more) }
      const workflow = workflowOf({ 1: { type: "Own", values: Record.values(saved) } })
      assert.deepStrictEqual(yield* sent(workflow, specs), { "1": sends })
      const { "1": widgets = [] } = yield* shown(workflow, specs)
      assert.deepStrictEqual(
        Array.map(widgets, ([name, value]) => [name, value]),
        Array.map(Record.toEntries(saved), ([name, value]) => [name, value])
      )
    })
  )

  it.effect("that the class declares too does not make room for a value more", () =>
    Effect.gen(function* () {
      const Own = yield* classOf("Own", declaring, pack)
      const values = ["cat.png", "image", 5, "extra"]
      assert.deepStrictEqual(yield* problemsOf(workflowOf({ 1: { type: "Own", values } }), { Own }), [
        Problem.cases.WidgetsMismatch.make({ nodeId: "1", classType: "Own", expected: 3, actual: 4 })
      ])
    })
  )
})

describe("A template of inputs that the editor gives a class", () => {
  const classes = Effect.all({
    Mesh: classOf("Mesh", { file: ["STRING", {}] }, { output: ["MESH"] }),
    CustomCombo: classOf("CustomCombo", customCombo, { output: ["STRING", "INT"] }),
    SaveGLB: classOf("SaveGLB", saveGlb, { output_node: true })
  })

  it.effect("carries them through, and lets no one set them", () =>
    Effect.gen(function* () {
      const specs = yield* classes
      const editor = yield* EditorWorkflow.decode(
        workflowOf({
          1: { type: "Mesh", outputs: ["MESH"], values: ["toy.glb"] },
          2: { type: "CustomCombo", outputs: ["STRING"], values: ["Turbo", 0, "Quality", "Turbo", ""] },
          3: {
            type: "SaveGLB",
            inputs: { mesh: socket("MESH", [1, 0]), filename_prefix: widget("STRING", [2, 0]) },
            values: ["3d/out", ""]
          }
        })
      )
      const template = yield* Template.make(yield* EditorWorkflow.toApi(editor, specs), specs)
      assert.deepStrictEqual(
        Array.map(template.parameters, ({ address }) => address),
        ["1.file"]
      )
      const applied = yield* Template.apply(template, { "1.file": "other.glb" })
      assert.deepStrictEqual(
        Record.map(applied, ({ inputs }) => inputs),
        {
          "1": { file: "other.glb" },
          "2": { choice: "Turbo", index: 1, option1: "Quality", option2: "Turbo", option3: "" },
          "3": { mesh: ["1", 0], filename_prefix: ["2", 0], image: "" }
        }
      )
      const refused = yield* Effect.flip(Template.apply(template, { "2.choice": "Quality", "2.index": 0 }))
      assert.deepStrictEqual(refused.problems, [
        Problem.cases.NotSettable.make({
          nodeId: "2",
          classType: "CustomCombo",
          input: "choice",
          reason: "the editor works out the node's index from it when it queues, which a template cannot do yet"
        }),
        Problem.cases.NotSettable.make({
          nodeId: "2",
          classType: "CustomCombo",
          input: "index",
          reason: "the editor fills this input of the node itself"
        })
      ])
    })
  )

  it.effect("still refuses a name that is only near one of them", () =>
    Effect.gen(function* () {
      const misspelled = {
        "1": { class_type: "Mesh", inputs: { file: "toy.glb" } },
        "2": { class_type: "CustomCombo", inputs: { choice: "a", indx: 0, option1: "a" } },
        "3": { class_type: "SaveGLB", inputs: { mesh: ["1", 0], filename_prefix: ["2", 0], imag: "" } }
      }
      const refused = yield* Effect.flip(Template.make(misspelled, yield* classes))
      const { UnknownInput } = Problem.cases
      assert.deepStrictEqual(refused.problems, [
        UnknownInput.make({ nodeId: "2", classType: "CustomCombo", input: "indx", closest: ["index"] }),
        UnknownInput.make({ nodeId: "3", classType: "SaveGLB", input: "imag", closest: ["image"] })
      ])
    })
  )
})

// rgthree-comfy's Power Lora Loader: `/object_info` shows `model` and `clip`,
// the class takes any name, and its script makes and saves these.
describe("A LoRA list, whose rows its class does not declare", () => {
  const loader = "Power Lora Loader (rgthree)"
  const from = { python_module: "custom_nodes.rgthree-comfy" }
  const ink = { on: true, lora: "styles/ink.safetensors", strength: 0.8, strengthTwo: null }
  const values = {
    divider: {},
    PowerLoraLoaderHeaderWidget: { type: "PowerLoraLoaderHeaderWidget" },
    lora_1: ink,
    lora_2: { on: false, lora: "grain.safetensors", strength: 1, strengthTwo: null },
    "divider#1": {},
    "\u2795 Add Lora": ""
  }

  it.effect.each<readonly [read: string, restoreNamed: boolean]>([
    ["by name", true],
    ["by place", false]
  ])("is sent as it was saved, read %s, and opens again from a template's picture", ([, restoreNamed]) =>
    Effect.gen(function* () {
      const classes = {
        [loader]: yield* classOf(
          loader,
          {},
          { ...from, optional: { model: ["MODEL"], clip: ["CLIP"] }, output: ["MODEL", "CLIP"] }
        ),
        Model: yield* classOf("Model", {}, { ...from, output: ["MODEL"] }),
        Keep: yield* classOf("Keep", { model: ["MODEL"] }, { ...from, output_node: true })
      }
      const editor = yield* EditorWorkflow.decode(
        workflowOf({
          1: { type: "Model", outputs: ["MODEL"] },
          2: {
            type: loader,
            inputs: { model: socket("MODEL", [1, 0]), clip: socket("CLIP") },
            outputs: ["MODEL"],
            values: Record.values(values),
            named: values
          },
          3: { type: "Keep", inputs: { model: socket("MODEL", [2, 0]) } }
        })
      )
      const api = yield* EditorWorkflow.toApi(editor, classes)
      assert.deepStrictEqual(api["2"]?.inputs, { ...values, model: ["1", 0] })
      const applied = yield* Template.apply(yield* Template.make(api, classes), {})
      assert.deepStrictEqual(applied["2"]?.inputs["lora_1"], ink)
      assert.deepStrictEqual(yield* EditorWorkflow.withValues(editor, applied, classes), editor)
    }).pipe(Effect.provideService(EditorWorkflow.NamedValuesRestore, restoreNamed))
  )
})
