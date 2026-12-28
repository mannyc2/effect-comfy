/**
 * What a widget is: from the input it sets and the value it holds or, when the
 * class of its node is not known, from the value alone.
 */
import { Array, Data, Option, Predicate, Record, Schema, String } from "effect"
import type * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"
import * as NodeSpec from "../../workflow/NodeSpec.ts"
import type * as WorkflowView from "../WorkflowView.ts"
import { decodeNumber, decodeRecord, decodeText, textField } from "./saved.ts"

type WidgetKind = WorkflowView.WidgetKind
export const WidgetKind = Data.taggedEnum<WidgetKind>()

/**
 * What a value is as text, nothing for one that is not text, a number or a list of
 * these. Lists are read `depth` deep: a file may hold thousands, one in the other.
 */
export const asText = (value: unknown, depth = 8): string =>
  Predicate.isString(value)
    ? value
    : Predicate.isNullish(value)
      ? ""
      : Array.isArray(value) && depth > 0
        ? Array.join(
            Array.map(value, (each) => asText(each, depth - 1)),
            ", "
          )
        : Predicate.isNumber(value) || Predicate.isBoolean(value)
          ? `${value}`
          : ""

// How the editor shows a number: its range, how many decimals it has, and the
// colors of its slider when it is on one, none for a plain slider.
interface Dial {
  readonly min: number
  readonly max: number
  readonly step: number
  readonly places: number
  readonly slider: Option.Option<ReadonlyArray<NodeSpec.ColorStop>>
}

// No number has more decimals to show than this.
const mostPlaces = 20

const placesOf = (count: number): number => Math.min(mostPlaces, Math.max(0, Math.trunc(count)))

// What a slider of colors has when nothing says which.
const greys: ReadonlyArray<NodeSpec.ColorStop> = [
  { offset: 0, color: [0, 0, 0] },
  { offset: 1, color: [255, 255, 255] }
]

const sliderOf = (
  widget: string | undefined,
  stops: ReadonlyArray<NodeSpec.ColorStop> = []
): Option.Option<ReadonlyArray<NodeSpec.ColorStop>> =>
  widget === "slider"
    ? Option.some([])
    : widget === "gradientslider"
      ? Option.some(stops.length > 1 ? stops : greys)
      : Option.none()

// How a class has its number shown, with what the editor takes when it does not
// say (`useIntWidget.ts`, `useFloatWidget.ts`).
const intDial = (
  { max = 2048, min = 0, step = 1 }: typeof NodeSpec.InputSpec.cases.Int.Type,
  display: NodeSpec.InputDisplay | undefined
): Dial => ({ min, max, step, places: 0, slider: display?.widget === "slider" ? Option.some([]) : Option.none() })

const floatDial = (
  { max = 2048, min = 0, step = 0 }: typeof NodeSpec.InputSpec.cases.Float.Type,
  display: NodeSpec.InputDisplay | undefined
): Dial => {
  const each = step > 0 ? step : 0.5
  const places = placesOf(-Math.floor(Math.log10(each)))
  return { min, max, step: each, places, slider: sliderOf(display?.widget, display?.stops) }
}

const decodeStops = Schema.decodeUnknownOption(Schema.Array(NodeSpec.ColorStop))

// What a node of two of ComfyUI's own classes says of its number, which goes
// before what the class does (`customWidgets.ts`). The editor heeds the slider it
// asks for only where a subgraph's node shows the number.
const dialled = (dial: Dial, { isInner, node }: Owner): Dial => {
  if (node.type !== "PrimitiveInt" && node.type !== "PrimitiveFloat") {
    return dial
  }
  const own = Option.getOrElse(decodeRecord(node.properties), (): Readonly<Record<string, unknown>> => ({}))
  const number = (name: string) => Option.flatMap(Record.get(own, name), (value) => decodeNumber(value))
  const ranged = {
    ...dial,
    min: Option.getOrElse(number("min"), () => -Infinity),
    max: Option.getOrElse(number("max"), () => Infinity)
  }
  if (node.type === "PrimitiveInt") {
    return ranged
  }
  const stops = Option.flatMap(Record.get(own, "gradient_stops"), (value) => decodeStops(value))
  return {
    ...ranged,
    places: Option.match(number("precision"), { onNone: () => dial.places, onSome: (places) => placesOf(places) }),
    slider: isInner
      ? sliderOf(Option.getOrUndefined(textField(own, "display")), Option.getOrUndefined(stops))
      : Option.none()
  }
}

// Nothing is part of the way along a range without an end.
const shareOf = (number: number, { max, min }: Dial): number => {
  const share = (number - min) / (max - min)
  return Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0
}

const numberKind = (value: unknown, dial: Dial): WidgetKind => {
  const { max, min, places, slider, step } = dial
  const held = decodeNumber(value)
  if (Option.isNone(held)) {
    return plainNumber(asText(value), places)
  }
  const number = held.value
  const share = shareOf(number, dial)
  return Option.match(slider, {
    onSome: (stops) => WidgetKind.Slider({ value: number, places, share, stops }),
    onNone: () =>
      WidgetKind.Number({
        value: number,
        places,
        lowest: number <= min,
        highest: number >= max,
        // Nodes 2.0 shows it for fewer than a thousand steps
        // (`WidgetInputNumberInput.vue`).
        share: (max - min) / step < 1000 ? Option.some(share) : Option.none()
      })
  })
}

// A number of which no range is known.
const plainNumber = (value: number | string, places: number): WidgetKind =>
  WidgetKind.Number({ value, places, lowest: false, highest: false, share: Option.none() })

// The loaders that the editor knows the model files of, and what the input that
// has the file is called (`modelNodeMappings.ts`). Those of custom nodes are left
// out.
const loaders: Readonly<Record<string, string>> = {
  AudioEncoderLoader: "audio_encoder_name",
  CLIPLoader: "clip_name",
  CLIPVisionLoader: "clip_name",
  CheckpointLoaderSimple: "ckpt_name",
  ControlNetLoader: "control_net_name",
  FrameInterpolationModelLoader: "model_name",
  GLIGENLoader: "gligen_name",
  ImageOnlyCheckpointLoader: "ckpt_name",
  LatentUpscaleModelLoader: "model_name",
  LoadBackgroundRemovalModel: "bg_removal_name",
  LoadLoraModel: "lora_name",
  LoadLoraTextEncoder: "lora_name",
  LoadMoGeModel: "model_name",
  LoraLoader: "lora_name",
  LoraLoaderModelOnly: "lora_name",
  ModelPatchLoader: "name",
  OpticalFlowLoader: "model_name",
  StyleModelLoader: "style_model_name",
  UNETLoader: "unet_name",
  UpscaleModelLoader: "model_name",
  VAELoader: "vae_name"
}

// On a subgraph's node the editor does not know it for a loader's. One of a row
// is called by its last part (`loras.0.lora_name`).
const isModel = ({ isInner, node }: Owner, name: string): boolean =>
  !isInner && Option.contains(Record.get(loaders, node.type), Array.lastNonEmpty(String.split(name, ".")))

// A list of one, or none, has nothing on either side. One that lacks the value,
// such as a model the server does not have, has.
const choiceKind = (
  value: unknown,
  options: ReadonlyArray<unknown>,
  { file, model = false }: { readonly file?: NodeSpec.UploadKind | undefined; readonly model?: boolean } = {}
): WidgetKind => {
  const alone = options.length < 2
  return WidgetKind.Choice({
    text: asText(value),
    first: alone || value === options[0],
    last: alone || value === options[options.length - 1],
    file: Option.fromUndefinedOr(file),
    model
  })
}

const colorOf = (value: unknown): string => {
  if (Predicate.isString(value)) {
    return value
  }
  const number = Option.getOrElse(decodeNumber(value), () => 0)
  const color = Math.min(0xffffff, Math.max(0, Math.round(number)))
  return `#${String.padStart(color.toString(16), 6, "0")}`
}

const decodeColors = Schema.decodeUnknownOption(Schema.Array(Schema.String))

const toggleKind = (value: unknown, display: NodeSpec.InputDisplay | undefined): WidgetKind =>
  WidgetKind.Toggle({
    on: value === true,
    labels:
      display?.on === undefined && display?.off === undefined
        ? Option.none()
        : Option.some({ on: display.on ?? "true", off: display.off ?? "false" })
  })

const decodeResolution = Schema.decodeUnknownOption(
  Schema.Struct({ aspect_ratio: Schema.String, megapixels: Schema.Finite, multiple: Schema.Finite })
)

// The size that a ratio such as "16:9 (Widescreen)" comes to with so many
// megapixels, when each side is a multiple of some number, none for one of no
// size (`WidgetResolutionPreview.vue`).
const resolutionOf = (values: Readonly<Record<string, unknown>>): Option.Option<WorkflowView.Point> =>
  Option.flatMap(decodeResolution(values), ({ aspect_ratio, megapixels, multiple }) =>
    Option.flatMap(
      Option.fromNullishOr(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/u.exec(aspect_ratio)),
      ([, wide, high]) => {
        const scale = Math.sqrt((megapixels * 1024 * 1024) / (Number(wide) * Number(high)))
        const pixels = (parts: number) => evenly((parts * scale) / multiple) * multiple
        const size = { x: pixels(Number(wide)), y: pixels(Number(high)) }
        return Option.liftPredicate(size, ({ x, y }) => x > 0 && y > 0 && Number.isFinite(x * y))
      }
    )
  )

// The nearest whole number, and the even one of two as near, as Python rounds.
const evenly = (value: number): number => {
  const nearest = Math.round(value)
  return nearest - value === 0.5 && nearest % 2 !== 0 ? nearest - 1 : nearest
}

/**
 * The node that a widget is of, and whether it `isInner`: in a subgraph, whose
 * own node shows the widget.
 */
export interface Owner {
  readonly node: EditorWorkflow.Node
  readonly isInner: boolean
}

/**
 * What an input's widget holds: its value, those of all its node's widgets,
 * whether it is a second widget for the same input, what its text box says while
 * it is empty, and whose it is, none for the widget that a PrimitiveNode copies.
 */
export interface Held {
  readonly value: unknown
  readonly values: Readonly<Record<string, unknown>>
  readonly second: boolean
  readonly placeholder: string
  readonly owner: Option.Option<Owner>
}

/** A text box says what its class asks for, or else the name of its widget. */
export const placeholderOf = ({ display }: NodeSpec.InputSlot, name: string): string =>
  Option.getOrElse(decodeText(display?.placeholder), () => name)

const decodeFrame = Schema.decodeUnknownOption(Schema.Struct({ width: Schema.Finite, height: Schema.Finite }))

// Every node that shows a model has the same tools, but for two of ComfyUI's own.
const stageKind = ({ owner, values }: Held): WidgetKind => {
  const isOf = (type: string) => Option.exists(owner, ({ node }) => node.type === type)
  return WidgetKind.Model({
    frame: Option.flatMap(decodeFrame(values), ({ height, width }) =>
      Option.liftPredicate({ x: width, y: height }, ({ x, y }) => x > 0 && y > 0)
    ),
    records: isOf("Load3D"),
    backdrop: !isOf("Load3DAdvanced")
  })
}

// The widgets the editor draws for types of its own that a class can take a
// value of. The rest of them only Nodes 2.0 can draw.
const editorKinds: Readonly<Record<string, (held: Held) => WidgetKind>> = {
  COLOR: ({ value }) => WidgetKind.Color({ color: colorOf(value), alpha: true }),
  COLORS: ({ value }) => WidgetKind.Palette({ colors: Option.getOrElse(decodeColors(value), () => []) }),
  TEXTAREA: ({ placeholder, value }) => WidgetKind.TextBox({ text: asText(value), placeholder }),
  MARKDOWN: ({ value }) => WidgetKind.Markdown({ text: asText(value) }),
  AUDIO_UI: () => WidgetKind.Player({ plays: "Nothing" }),
  // The player of what was recorded, then the button.
  AUDIO_RECORD: ({ second }) => (second ? WidgetKind.Record() : WidgetKind.Player({ plays: "Recording" })),
  PREVIEW_3D: (held) => stageKind(held),
  LOAD_3D: (held) => stageKind(held),
  LOAD_3D_ADVANCED: (held) => stageKind(held),
  CAMERA_ANGLE_VIEW: () => WidgetKind.Camera(),
  CAMERA_INFO_STATE: () => WidgetKind.Camera(),
  RESOLUTION_PREVIEW: ({ values }) => WidgetKind.Resolution({ size: resolutionOf(values) }),
  WEBCAM: () => WidgetKind.Webcam(),
  COMFY_BRANCH_SELECTOR: ({ value }) => guessedChoice(value)
}

const editorType = (slot: NodeSpec.InputSlot): string => slot.widgetType ?? NodeSpec.socketType(slot)

/**
 * Whether the editor has a widget of its own for an input that is otherwise a
 * link, so it is no plain socket.
 */
export const isDrawnByEditor = (slot: NodeSpec.InputSlot): boolean => Record.has(editorKinds, editorType(slot))

/** What the widget of an input is, and what it holds. */
export const inputKind = (slot: NodeSpec.InputSlot, held: Held): WidgetKind => {
  const { owner, value } = held
  const own = slot.widgetType ?? (NodeSpec.InputSpec.guards.Link(slot.spec) ? NodeSpec.socketType(slot) : "")
  const drawn = Record.get(editorKinds, own)
  if (Option.isSome(drawn)) {
    return drawn.value(held)
  }
  // The editor has a widget of its own for the box of this class.
  const isCrop = Option.exists(owner, ({ node }) => node.type === "ImageCropV2")
  const type = editorType(slot)
  const special = () => WidgetKind.Special({ type: isCrop && type === "BOUNDING_BOX" ? "IMAGECROP" : type })
  if (slot.widgetType !== undefined && slot.socketType === undefined && !NodeSpec.takesValue(slot.spec)) {
    return special()
  }
  const numberOn = (dial: Dial) =>
    numberKind(value, Option.match(owner, { onNone: () => dial, onSome: (whose) => dialled(dial, whose) }))
  return NodeSpec.InputSpec.match(slot.spec, {
    Int: (int) =>
      slot.display?.widget === "color"
        ? WidgetKind.Color({ color: colorOf(value), alpha: false })
        : numberOn(intDial(int, slot.display)),
    Float: (float) => numberOn(floatDial(float, slot.display)),
    String: ({ multiline }) =>
      slot.widgetType !== undefined && slot.widgetType !== "STRING"
        ? special()
        : multiline
          ? WidgetKind.TextBox({ text: asText(value), placeholder: held.placeholder })
          : WidgetKind.Text({ text: asText(value) }),
    Boolean: () => toggleKind(value, slot.display),
    Combo: ({ options, upload }) =>
      choiceKind(value, options, {
        file: upload,
        model: Option.exists(owner, (whose) => isModel(whose, slot.name))
      }),
    DynamicCombo: ({ options }) =>
      choiceKind(
        value,
        Array.map(options, ({ key }) => key)
      ),
    DynamicGroup: () => special(),
    Autogrow: () => special(),
    Dynamic: () => special(),
    Link: () => special(),
    Opaque: () => special()
  })
}

// A number of a box, with the range the editor gives it (`useBoundingBoxWidget.ts`).
const boxField = (label: string, min: number) => ({
  label,
  kind: (value: unknown) => numberKind(value, { min, max: 8192, step: 1, places: 0, slider: Option.none() })
})

/** What the editor calls the control after a widget. */
export const controlLabel = "control after generate"

/** The widgets the editor adds that set no input, by name. */
export const addedKinds: Readonly<
  Record<string, { readonly label: string; readonly kind: (value: unknown) => WidgetKind }>
> = {
  control_after_generate: { label: controlLabel, kind: (value) => WidgetKind.Control({ mode: asText(value) }) },
  control_filter_list: {
    label: controlLabel,
    kind: (value) => WidgetKind.Text({ text: asText(value) })
  },
  "Auto-refresh after generation": {
    label: "Auto-refresh after generation",
    kind: (value) => toggleKind(value, undefined)
  },
  refresh: { label: "refresh", kind: () => WidgetKind.Button() },
  upload: { label: "choose file to upload", kind: () => WidgetKind.Button() },
  "upload 3d model": { label: "upload 3d model", kind: () => WidgetKind.Button() },
  "upload extra resources": { label: "upload extra resources", kind: () => WidgetKind.Button() },
  clear: { label: "clear", kind: () => WidgetKind.Button() },
  image: { label: "image", kind: () => WidgetKind.Model({ frame: Option.none(), records: false, backdrop: true }) },
  x: boxField("x", 0),
  y: boxField("y", 0),
  width: boxField("width", 1),
  height: boxField("height", 1)
}

// One of a list that is not known.
const guessedChoice = (value: unknown): WidgetKind =>
  WidgetKind.Choice({ text: asText(value), first: false, last: false, file: Option.none(), model: false })

/** What a widget is by the type of its input and its value alone, for a class no spec was given for. */
export const guessedKind = (type: string, value: unknown): WidgetKind =>
  Predicate.isBoolean(value)
    ? toggleKind(value, undefined)
    : Predicate.isNumber(value)
      ? plainNumber(value, Number.isInteger(value) && type !== "FLOAT" ? 0 : shownDecimals(value))
      : type === "COMBO"
        ? guessedChoice(value)
        : String.includes(asText(value), "\n") || String.length(asText(value)) > 80
          ? WidgetKind.TextBox({ text: asText(value), placeholder: "" })
          : type === "STRING"
            ? WidgetKind.Text({ text: asText(value) })
            : guessedChoice(value)

const shownDecimals = (value: number): number =>
  Math.min(
    4,
    Math.max(
      1,
      Option.match(Array.get(String.split(`${value}`, "."), 1), { onNone: () => 1, onSome: (part) => part.length })
    )
  )
