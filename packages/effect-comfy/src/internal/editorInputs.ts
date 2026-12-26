/**
 * What ComfyUI's editor adds to the inputs of a class (ComfyUI_frontend
 * 1.59.6): the types it draws a widget of its own for, which `NodeCodegen`
 * writes as inputs that take a value, and the inputs it gives some of ComfyUI's
 * classes itself, which `EditorWorkflow` sends as the editor does and
 * `Template.make` takes, although the classes do not declare them. ComfyUI
 * checks only the inputs a class declares, and passes the others to a class
 * that takes any (`accept_all_inputs`, as CustomCombo does).
 */
import { Array, Option, Record } from "effect"

/**
 * The types of its own for which the editor draws a widget, beside those of the
 * value types (`EditorWorkflow` says what each saves and sends).
 */
export const widgetTypes = [
  "COLOR",
  "COLORS",
  "BOUNDING_BOXES",
  "CURVE",
  "COMPOSITOR",
  "VIDEO_EDIT",
  "PAINTER",
  "RANGE",
  "TEXTAREA",
  "MARKDOWN",
  "CHART",
  "GALLERIA",
  "LIGHT_INFO_PREVIEW",
  "COMFY_BRANCH_SELECTOR",
  "COMFY_BRANCH_INPUT_NAMES",
  "BOUNDING_BOX",
  "IMAGECOMPARE",
  "RESOLUTION_PREVIEW",
  "CAMERA_INFO_STATE",
  "AUDIO_UI",
  "CAMERA_ANGLE_VIEW",
  "COMFY_DYNAMICGROUP_V3",
  "IMAGEUPLOAD",
  "AUDIOUPLOAD",
  "PREVIEW_3D",
  "LOAD_3D",
  "LOAD_3D_ADVANCED",
  "WEBCAM",
  "AUDIO_RECORD"
] as const

/**
 * What the editor sends for those of these widgets that hold no value of their
 * own: for a comparison, no pictures yet; for a 3D view, no camera, so that the
 * node starts at a view of its own; and no recording.
 */
export const fixedValues = {
  IMAGECOMPARE: ["", ""],
  PREVIEW_3D: "",
  LOAD_3D: "",
  LOAD_3D_ADVANCED: "",
  AUDIO_RECORD: ""
} as const

/**
 * Whether the editor draws a widget for an input of type `own`, which is no
 * value type: one it has for the type, another that the class names
 * (`widgetType`), or, when the class says that the input is not meant to be
 * linked (`socketless`), a plain one. A node pack's own editor script can draw
 * one for any other type, which nothing here tells.
 */
export const drawsWidget = (
  own: string,
  {
    socketless,
    widgetType = own
  }: { readonly socketless?: boolean | undefined; readonly widgetType?: string | undefined }
): boolean => widgetType !== own || socketless === true || Array.contains<string>(widgetTypes, own)

/**
 * The inputs for which the editor's own extensions draw widgets of their own,
 * by class. An input the class does not declare comes after its inputs.
 */
export const classWidgets = {
  // Load3D's viewer, in place of its `image` socket (load3d.ts).
  Load3D: ["image"],
  // The 3D view of a preview or a save (load3dLazy.ts).
  Preview3D: ["image"],
  SaveGLB: ["image"],
  // Where the choice is among the options that follow it (customWidgets.ts).
  CustomCombo: ["index"]
} as const

const byClass: Readonly<Record<string, ReadonlyArray<string>>> = classWidgets

/** CustomCombo's options, from the first: `option1`, `option2`, ... */
export const customComboOption = (index: number): string => `option${index + 1}`

/** Whether `input` is one of CustomCombo's options. */
export const isCustomComboOption = (input: string): boolean => /^option[1-9]\d*$/.test(input)

/** The inputs in `classWidgets` that the editor gives a node of class `classType`. */
export const givenTo = (classType: string): ReadonlyArray<string> =>
  Option.getOrElse(Record.get(byClass, classType), () => [])

// Inputs a class declares for what the editor keeps there itself: the boxes a
// canvas last started from, by which it tells new ones, and the names of a
// node's branches.
const keptByEditor: Readonly<Record<string, ReadonlyArray<string>>> = {
  CreateBoundingBoxes: ["last_incoming"],
  BranchNode: ["branch_names"]
}

/** Whether the editor gives a node of class `classType` the input `input` itself. */
export const givenByEditor = (classType: string, input: string): boolean =>
  Array.contains(givenTo(classType), input) ||
  (classType === "CustomCombo" && isCustomComboOption(input)) ||
  Option.exists(Record.get(keptByEditor, classType), (inputs) => Array.contains(inputs, input))

/**
 * The input of the node that the editor works out from `input` when it
 * queues: CustomCombo's index, from its choice. Setting `input` alone would
 * leave that one as it was.
 */
export const workedOutFrom = (classType: string, input: string): Option.Option<string> =>
  classType === "CustomCombo" && input === "choice" ? Option.some("index") : Option.none()
