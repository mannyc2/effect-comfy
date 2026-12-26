/** The widgets that the editor draws for each input, what each saves and what it sends. */
import { Array, Data, Option, Predicate, Record } from "effect"
import * as EditorInputs from "../../../internal/editorInputs.ts"
import * as NodeSpec from "../../NodeSpec.ts"

// A widget's value, with the input it belongs to: one of the class's own
// inputs, or one that an option of a DynamicCombo or an editor extension adds.
export type Widget = readonly [NodeSpec.InputSlot, unknown]

// What a widget sends when the editor queues the workflow.
export type Sends = Data.TaggedEnum<{
  // The value it holds: the one saved for it, or else its default.
  Held: {}
  // A value of its own, whatever the node saved.
  Fixed: { readonly value: unknown }
  // A value its extension works out when the editor queues, from the inputs
  // the node sends (a linked one as `[node, slot]`) and its other widgets.
  Computed: {
    readonly value: (sent: Readonly<Record<string, unknown>>, widgets: ReadonlyArray<Widget>) => unknown
  }
  // Nothing: it only shows something, or it is a button.
  Nothing: {}
  // A value the editor makes when it queues, which only it can.
  QueueTime: { readonly reason: string }
}>

export const Sends = Data.taggedEnum<Sends>()

// One entry a widget saves, as `fromApi` writes it: the value the widget
// holds, a value of its own, the mode a "control after generate" choice is
// saved in, or one of a bounding box's fields, which the editor saves after
// the box: the box's own, or else its default's
// (`{ x: 0, y: 0, width: 512, height: 512 }`). A value of its own that belongs
// to another widget, such as a button beside the input's, has that widget's
// `name`.
export type Fill = Data.TaggedEnum<{
  Holding: {}
  Always: { readonly value: unknown; readonly name?: string }
  Control: {}
  BoxField: { readonly field: "x" | "y" | "width" | "height"; readonly otherwise: number }
}>

export const Fill = Data.taggedEnum<Fill>()

const holding = Fill.Holding()

const always = (value: unknown, name?: string): Fill => Fill.Always({ value, ...(name === undefined ? {} : { name }) })

export const controlMode = Fill.Control()

const boxField = (field: "x" | "y" | "width" | "height", otherwise: number): Fill => Fill.BoxField({ field, otherwise })

// The entry `fill` saves for a widget that holds `holds`.
export const filled = (fill: Fill, holds: unknown, control: NodeSpec.ControlMode): unknown =>
  Fill.$match(fill, {
    Holding: () => holds,
    Always: ({ value }) => value,
    Control: () => control,
    BoxField: ({ field, otherwise }) =>
      Predicate.isObject(holds) && Predicate.hasProperty(holds, field) && Predicate.isNumber(holds[field])
        ? holds[field]
        : otherwise
  })

// The widgets the editor draws for an input: the entries they save, which
// `toApi` reads as many of and `fromApi` writes each of (the input's own value
// first, for widgets that send what they hold), and what they send.
// `socketless` when the editor gives the input no socket.
export interface Drawn {
  readonly saves: ReadonlyArray<Fill>
  readonly sends: Sends
  readonly socketless?: true
}

export const held = (...after: ReadonlyArray<Fill>): Drawn => ({ saves: [holding, ...after], sends: Sends.Held() })

export const unsent = (...saves: ReadonlyArray<Fill>): Drawn => ({ saves, sends: Sends.Nothing() })

const fixed = (value: unknown, ...saves: ReadonlyArray<Fill>): Drawn => ({ saves, sends: Sends.Fixed({ value }) })

const atQueue = (reason: string, ...saves: ReadonlyArray<Fill>): Drawn => ({
  saves,
  sends: Sends.QueueTime({ reason })
})

// A 3D view: its own value is always empty. For a viewer, the editor sends
// its camera instead, which ComfyUI's 3D preview and save nodes do without:
// they start from a view of their own.
const view3d = fixed(EditorInputs.fixedValues.LOAD_3D, always(""))

// The upload buttons of Comfy.UploadImage (for images and videos) and
// Comfy.UploadAudio, which save `"image"` and `""`.
const imageUpload = unsent(always("image"))

const audioUpload = unsent(always(""))

// The widgets the editor draws for types of its own (ComfyUI_frontend
// 1.59.6), by type: `EditorInputs.widgetTypes`, which `NodeSuggestions` reads
// for the same reason. The value types' widgets are `valueWidget`'s.
const typeWidgets: Readonly<Record<(typeof EditorInputs.widgetTypes)[number], Drawn>> = {
  COLOR: held(),
  COLORS: held(),
  BOUNDING_BOXES: held(),
  CURVE: held(),
  COMPOSITOR: held(),
  VIDEO_EDIT: held(),
  PAINTER: held(),
  RANGE: held(),
  TEXTAREA: held(),
  MARKDOWN: held(),
  CHART: held(),
  GALLERIA: held(),
  LIGHT_INFO_PREVIEW: held(),
  COMFY_BRANCH_SELECTOR: held(),
  COMFY_BRANCH_INPUT_NAMES: { ...held(), socketless: true },
  // The box, then its x, y, width and height fields, saved but not sent.
  BOUNDING_BOX: held(boxField("x", 0), boxField("y", 0), boxField("width", 512), boxField("height", 512)),
  // Filled in only when the node runs.
  IMAGECOMPARE: fixed(EditorInputs.fixedValues.IMAGECOMPARE),
  RESOLUTION_PREVIEW: unsent(),
  CAMERA_INFO_STATE: unsent(),
  AUDIO_UI: unsent(),
  CAMERA_ANGLE_VIEW: unsent(holding),
  // How many rows a DynamicGroup holds, followed by the rows' fields
  // (`NodeSpec.expandedInputs`), in a hidden widget (`dynamicGroupWidget.ts`).
  COMFY_DYNAMICGROUP_V3: { ...unsent(holding), socketless: true },
  IMAGEUPLOAD: imageUpload,
  AUDIOUPLOAD: audioUpload,
  PREVIEW_3D: view3d,
  LOAD_3D: view3d,
  LOAD_3D_ADVANCED: view3d,
  WEBCAM: atQueue(
    "the editor takes a picture with the webcam for this when it queues; load one with LoadImage instead",
    holding
  ),
  // The recording, then its record button. A recording is never saved, so
  // the editor sends no file name, which ComfyUI fails on only if the node
  // runs.
  AUDIO_RECORD: fixed(EditorInputs.fixedValues.AUDIO_RECORD, always(""), always(""))
}

const editorWidgets: Readonly<Record<string, Drawn>> = typeWidgets

export const valueOf = (widgets: ReadonlyArray<Widget>, name: string): Option.Option<unknown> =>
  Option.map(
    Array.findFirst(widgets, ([slot]) => slot.name === name),
    ([, value]) => value
  )

// CustomCombo's options (`customWidgets.ts`): `option1`, `option2`, ...
export const comboOption = (index: number): NodeSpec.InputSlot => ({
  name: EditorInputs.customComboOption(index),
  required: false,
  forceInput: false,
  spec: NodeSpec.InputSpec.cases.String.make({ multiline: false, dynamicPrompts: false })
})

// CustomCombo's index: where its choice is among its options, or -1. A
// choice fed by a link counts as the value its widget holds.
const comboIndex = (sent: Readonly<Record<string, unknown>>, widgets: ReadonlyArray<Widget>): number =>
  Option.match(
    Option.orElse(
      Option.filter(Record.get(sent, "choice"), (choice) => !Array.isArray(choice)),
      () => valueOf(widgets, "choice")
    ),
    {
      onNone: () => -1,
      onSome: (choice) =>
        Option.getOrElse(
          Array.findFirstIndex(
            Array.filter(widgets, ([slot]) => EditorInputs.isCustomComboOption(slot.name)),
            ([, option]) => option === choice
          ),
          () => -1
        )
    }
  )

// What the editor's own extensions draw for inputs of some of ComfyUI's
// classes, in place of their type's widget. An input a class lacks is added
// after its inputs, as `input_order` does not list it. The inputs are
// `EditorInputs.classWidgets`', which `Template.make` takes for the same
// reason: a widget missing from either does not compile.
const classWidgets: {
  readonly [Class in keyof typeof EditorInputs.classWidgets]: Readonly<
    Record<(typeof EditorInputs.classWidgets)[Class][number], Drawn>
  >
} = {
  // Load3D's viewer: its upload, extra resources and clear buttons, then the
  // scene, which the editor renders and uploads when it queues (load3d.ts).
  Load3D: {
    image: atQueue(
      "the editor renders the scene in its 3D viewer for this when it queues, which only it can do",
      always("upload3dmodel", "upload 3d model"),
      always("uploadExtraResources", "upload extra resources"),
      always("clear", "clear"),
      always("")
    )
  },
  // A 3D preview (load3dLazy.ts).
  Preview3D: { image: view3d },
  SaveGLB: { image: view3d },
  // Followed by its options, `comboOptions`.
  CustomCombo: {
    index: { saves: [holding], sends: Sends.Computed({ value: (sent, widgets) => comboIndex(sent, widgets) }) }
  }
}

const widgetsByClass: Readonly<Record<string, Readonly<Record<string, Drawn>>>> = classWidgets

// What a list saves that the editor fetches the choices of: the switch and the
// button after it (`useRemoteWidget.ts`). One of several choices has neither.
const refreshes = ({ multiselect, remote }: typeof NodeSpec.InputSpec.cases.Combo.Type): ReadonlyArray<Fill> =>
  remote === undefined || multiselect === true
    ? []
    : [always(false, "Auto-refresh after generation"), ...(remote.refreshButton ? [always("refresh", "refresh")] : [])]

// A value type's widget saves its value, then its "control after generate"
// choice, and a choice list's filter after that.
const valueWidget = (spec: NodeSpec.InputSpec): Drawn =>
  NodeSpec.InputSpec.match(spec, {
    Int: ({ control }) => (control ? held(controlMode) : held()),
    Float: ({ control }) => (control ? held(controlMode) : held()),
    Combo: (combo) =>
      held(...refreshes(combo), ...(combo.control ? [controlMode, always("", "control_filter_list")] : [])),
    String: () => held(),
    Boolean: () => held(),
    Link: () => held(),
    DynamicCombo: () => held(),
    DynamicGroup: () => held(),
    Autogrow: () => held(),
    Dynamic: () => held(),
    Opaque: () => held()
  })

// The widgets the editor draws for an input, by the type it looks them up by:
// the one `widgetType` names, or else the input's own. A widget type the
// converter does not know, such as a custom node's, is taken to save its
// value and send it, as is one for a type whose class asks for a widget with
// `socketless`. Any other input is a socket only.
export const drawnAs = (slot: NodeSpec.InputSlot): Option.Option<Drawn> => {
  if (slot.forceInput) {
    return Option.none()
  }
  const own = NodeSpec.typeOf(slot.spec)
  const type = slot.widgetType ?? own
  return Option.orElse(Record.get(editorWidgets, type), () => {
    if (type === own && !NodeSpec.InputSpec.guards.Link(slot.spec) && NodeSpec.takesValue(slot.spec)) {
      return Option.some(valueWidget(slot.spec))
    }
    return EditorInputs.drawsWidget(own, slot) ? Option.some(held()) : Option.none()
  })
}

// Whether the editor draws only a widget for an input, with no socket beside
// it. A class's own `socketless` does not say so: the editor (1.61.13) gives
// such an input a socket like any other, and sends what is linked to it.
export const hasNoSocket = (drawn: Option.Option<Drawn>): boolean =>
  Option.exists(drawn, ({ socketless }) => socketless === true)

// How the editor draws the inputs of a class, with its own extensions'
// widgets for some of them.
export const drawnIn = (spec: NodeSpec.NodeSpec): ((slot: NodeSpec.InputSlot) => Option.Option<Drawn>) => {
  const patched = Option.getOrElse(
    Record.get(widgetsByClass, spec.classType),
    (): Readonly<Record<string, Drawn>> => ({})
  )
  return (slot) => Option.orElse(Record.get(patched, slot.name), () => drawnAs(slot))
}

// The upload button the editor adds to a class with a required choice list
// that uploads an image or a video (Comfy.UploadImage), or a required `audio`
// that uploads audio (Comfy.UploadAudio). A 3D model's buttons are Load3D's
// own.
const uploadButton = (slot: NodeSpec.InputSlot): Option.Option<Drawn> => {
  if (!slot.required || !NodeSpec.InputSpec.guards.Combo(slot.spec)) {
    return Option.none()
  }
  const { upload } = slot.spec
  return upload === "image" || upload === "video"
    ? Option.some(imageUpload)
    : upload === "audio" && slot.name === "audio"
      ? Option.some(audioUpload)
      : Option.none()
}

// The widgets the editor adds after the inputs of a class, which `input_order`
// does not list: a 3D preview, and an upload button.
export const addedWidgets = (spec: NodeSpec.NodeSpec): ReadonlyArray<readonly [name: string, drawn: Drawn]> => [
  ...Array.filter(
    Record.toEntries(Option.getOrElse(Record.get(widgetsByClass, spec.classType), () => ({}))),
    ([name]) => !Array.some(spec.inputs, (slot) => slot.name === name)
  ),
  ...(Array.some(spec.inputs, (slot) => slot.name === "upload")
    ? []
    : Array.map(
        Array.take(Array.getSomes(Array.map(spec.inputs, (slot) => uploadButton(slot))), 1),
        (button) => ["upload", button] as const
      ))
]
