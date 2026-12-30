/**
 * ComfyUI's node definitions (`GET /api/object_info`) in one shape.
 *
 * ComfyUI describes each input as a loose `[type, options]` pair whose form
 * depends on the node's age: a choice list is `[["a", "b"], options]` in
 * older nodes and `["COMBO", { options: ["a", "b"] }]` in newer ones, and
 * nodes written against the V3 API send `null` for every unset option. This
 * module reads all of them into an `InputSpec`, so templates, the editor
 * converter and codegen never look at the raw pairs.
 *
 * Everything here is pure.
 *
 * @since 0.0.0
 */
import { Array, Effect, Match, Option, Predicate, Record, Schema, SchemaGetter, String, Struct } from "effect"
import { isNoLink } from "../internal/apiGraph.ts"
import { linkValueSchema } from "../internal/linkValues.ts"
import { NullAsMissing } from "../internal/nullAsMissing.ts"
import { bounded, Integer } from "../internal/numbers.ts"
import { oneOf } from "../internal/oneOf.ts"
import { fromPythonJson } from "../internal/pythonJson.ts"
import { typedField } from "../internal/typedField.ts"
import * as DecimalText from "./internal/decimalText.ts"

// -----------------------------------------------------------------------------
// Definitions
// -----------------------------------------------------------------------------

// A field ComfyUI copies from the class unchecked, so a custom node can send
// anything for it: `DESCRIPTION = ("text",)` arrives as a list. What is not a
// `schema` is read as `null`, not given, so one odd class does not make the
// whole answer unreadable.
const copied = <S extends Schema.Top>(schema: S) =>
  Schema.optional(Schema.NullOr(schema)).pipe(Schema.catchDecoding(() => Effect.succeedSome(null)))

// The name of a class or an input. A custom node can use a number or `None`,
// which JSON writes as text only where it is a key.
const Name = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]).pipe(
  Schema.decodeTo(Schema.String, { decode: SchemaGetter.String(), encode: SchemaGetter.passthroughSubtype() })
)

/**
 * One node class from `GET /api/object_info`, keeping ComfyUI's field names.
 * Each input spec is ComfyUI's `[type, options]` pair (or, for a choice list,
 * `[choices, options]`), passed through unchanged; `fromDefinition` reads them.
 * Nodes written against ComfyUI's V3 API send `null` for unset fields, so
 * every optional field also accepts `null`. Keys not listed here are dropped.
 *
 * ComfyUI sends most fields as the class has them, of whatever type. One that
 * is not of its own type is read as `null`, an `output` that is no list as an
 * empty one, and a class or input named by a number by that number's text.
 *
 * @since 0.0.0
 * @category definitions
 */
export const NodeDefinition = Schema.Struct({
  name: Name,
  display_name: copied(Schema.String),
  description: copied(Schema.String),
  category: copied(Schema.String),
  python_module: copied(Schema.String),
  output_node: copied(Schema.Boolean),
  api_node: copied(Schema.Boolean),
  deprecated: copied(Schema.Boolean),
  input: Schema.Struct({
    required: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
    optional: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
    hidden: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)))
  }),
  input_order: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        required: Schema.optional(Schema.NullOr(Schema.Array(Name))),
        optional: Schema.optional(Schema.NullOr(Schema.Array(Name)))
      })
    )
  ),
  output: Schema.Array(Schema.Unknown).pipe(Schema.catchDecoding(() => Effect.succeedSome([]))),
  // The output types, for a class that names none: a list of choices among them is no name.
  output_name: copied(Schema.Array(Schema.String)),
  // ComfyUI 0.46 sends `null` for an output whose node does not say (`[null]`).
  output_is_list: copied(Schema.Array(Schema.NullOr(Schema.Boolean))),
  // The template of each output that has the type of what its node is given.
  output_matchtypes: copied(Schema.Array(Schema.NullOr(Schema.String)))
})

/**
 * @since 0.0.0
 * @category definitions
 */
export type NodeDefinition = typeof NodeDefinition.Type

/**
 * The body of `GET /api/object_info`: node class to its definition.
 *
 * @since 0.0.0
 * @category definitions
 */
export const ObjectInfo = Schema.Record(Schema.String, NodeDefinition)

/**
 * @since 0.0.0
 * @category definitions
 */
export type ObjectInfo = typeof ObjectInfo.Type

/**
 * `ObjectInfo` from the text of a saved answer, as `curl` writes it to a file.
 * A `NaN` or an infinity, which Python writes though JSON has neither, is read
 * as `null`, as `GetObjectInfo` gives it.
 *
 * @since 0.0.16
 * @category definitions
 */
export const ObjectInfoFromJson = fromPythonJson(ObjectInfo)

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * A value in a choice list. Most are strings; a few nodes list numbers, and
 * custom ones `true` and `false`, or `null` for Python's `None`.
 *
 * @since 0.0.0
 * @category models
 */
export const Choice = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null])

/**
 * @since 0.0.0
 * @category models
 */
export type Choice = typeof Choice.Type

/**
 * Which kind of file a choice input can upload, from the editor's
 * `image_upload` (and `animated_image_upload`), `video_upload`,
 * `audio_upload` and `file_upload` options. `model` is a 3D model, as
 * ComfyUI's `UploadType.model` names `file_upload`.
 *
 * @since 0.0.5
 * @category models
 */
export const UploadKind = Schema.Literals(["image", "video", "audio", "model"])

/**
 * @since 0.0.5
 * @category models
 */
export type UploadKind = typeof UploadKind.Type

/**
 * What a choice input takes besides its `options`, for a class of ComfyUI's
 * own that checks the value itself. `any` is any value: `SelectModelDevice`
 * takes `gpu:1` on a server with one GPU, and `CustomCombo` the choices typed
 * into the node. `inputFile` is a file elsewhere in the server's folders than
 * the top of the input folder: `LoadLatent` lists only those, and loads
 * `latents/ComfyUI_00001_.latent [output]` too. A choice input with an
 * `upload` takes such a file without this mark.
 *
 * @since 0.0.12
 * @category models
 */
export const Unlisted = Schema.Literals(["any", "inputFile"])

/**
 * @since 0.0.12
 * @category models
 */
export type Unlisted = typeof Unlisted.Type

const Bound = Schema.optional(Schema.Finite)

/**
 * What a "control after generate" widget does to its input's value after
 * each run: keep it, step it up or down, or draw a new one.
 *
 * @since 0.0.2
 * @category models
 */
export const ControlMode = Schema.Literals(["fixed", "increment", "decrement", "randomize"])

/**
 * @since 0.0.2
 * @category models
 */
export type ControlMode = typeof ControlMode.Type

/**
 * Where the editor gets the choices of a list from when its class leaves that
 * to it: the server's `route`, such as `/internal/files/output`. After the list
 * it shows a switch that gets them again after each run and, with
 * `refreshButton`, a button that does so at once.
 *
 * @since 0.0.5
 * @category models
 */
export const RemoteChoices = Schema.Struct({ route: Schema.String, refreshButton: Schema.Boolean })

/**
 * @since 0.0.5
 * @category models
 */
export type RemoteChoices = typeof RemoteChoices.Type

/**
 * One choice of a DynamicCombo input: its key, and the inputs choosing it
 * adds, as ComfyUI defines them (raw, so a choice can hold another
 * DynamicCombo). `expandedInputs` reads them.
 *
 * @since 0.0.0
 * @category models
 */
export const DynamicOption = Schema.Struct({
  key: Schema.String,
  required: Schema.Record(Schema.String, Schema.Unknown),
  optional: Schema.Record(Schema.String, Schema.Unknown)
})

/**
 * @since 0.0.0
 * @category models
 */
export type DynamicOption = typeof DynamicOption.Type

/**
 * How an Autogrow input names the inputs it grows, as its template declares
 * them: `Prefix` names them `<prefix>0` up to `<prefix><max - 1>`
 * (`image0`, `image1`), and `Names` takes them from a list (`image_1`,
 * `image_2`, or `a`, `b`). Read the names with `autogrowNames`.
 *
 * @since 0.0.4
 * @category models
 */
export const AutogrowNames = Schema.TaggedUnion({
  Prefix: { prefix: Schema.String, max: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) },
  Names: { names: Schema.Array(Schema.String) }
})

/**
 * @since 0.0.4
 * @category models
 */
export type AutogrowNames = typeof AutogrowNames.Type

/**
 * What one input takes.
 *
 * - `Link`: a connection from another node's output of one of `types`
 *   (`"*"` takes any type).
 * - `Int`, `Float`, `String`, `Boolean`, `Combo`: a value. `control` is true
 *   when the editor shows a "control after generate" widget after it. An
 *   `Int`'s `controlMode` is the mode that widget starts in: `randomize`,
 *   which marks a seed, unless the class names another (`PrimitiveInt`'s
 *   `value` starts `fixed`). A spec with `control` and no `controlMode`
 *   starts at `randomize`, as the editor's does. `dynamicPrompts` means the
 *   editor rewrites the text when it queues it: it picks one of each `{a|b}`
 *   and drops comments. A `Combo` with `multiselect` (a MultiCombo) takes a
 *   list of its choices. One with `remote` has no `options` here: the editor
 *   asks the server for them. `files` marks one whose choices are the server's
 *   files though they need not look like any: `VAELoader`'s `vae_name` lists
 *   `pixel_space` too, and nothing else on a server without VAEs, and
 *   `TrainLoraNode`'s `existing_lora` lists `[None]`. `unlisted` marks one whose
 *   class checks the value itself, and takes some that `options` does not hold
 *   (see `Unlisted`).
 * - `DynamicCombo` (`COMFY_DYNAMICCOMBO_V3`): one of its `options`' keys.
 *   The inputs of the option it holds follow it, named under it
 *   (`format.codec`, see `expandedInputs`).
 * - `DynamicGroup` (`COMFY_DYNAMICGROUP_V3`): rows of the same fields, its
 *   `required` and `optional` inputs (raw, as ComfyUI defines them), named
 *   under it and the row's index (`loras.0.strength`). ComfyUI takes from
 *   `min` to `max` rows; the editor saves how many, which it never sends.
 * - `Autogrow` (`COMFY_AUTOGROW_V3`): copies of one `template` input (raw,
 *   as ComfyUI defines it), named under it by `names` (`images.image0`,
 *   `values.a`). The first `min` are required when the template is
 *   `required`; the rest can be left out.
 * - `Dynamic`: another V3 input that expands into dotted inputs, such as
 *   `COMFY_DYNAMICSLOT_V3`, or one of the kinds above whose spec this module
 *   cannot read.
 * - `Opaque`: a spec this module cannot read. It takes no value.
 *
 * Of the dynamic kinds, only a DynamicCombo takes a value of its own.
 *
 * Input types that are not one of the value types are links: ComfyUI cannot
 * tell a custom widget type from a custom link type, and neither can we. The
 * editor draws its own widget for some of them, such as a color (`COLOR`) or
 * a curve (`CURVE`): `EditorWorkflow` knows those, and a `Link`'s `default`
 * is the value ComfyUI gives such a widget.
 *
 * @since 0.0.0
 * @category models
 */
export const InputSpec = Schema.TaggedUnion({
  Link: { types: Schema.Array(Schema.String), default: Schema.optional(Schema.Unknown) },
  Int: {
    default: Bound,
    min: Bound,
    max: Bound,
    step: Bound,
    control: Schema.Boolean,
    controlMode: Schema.optional(ControlMode)
  },
  Float: { default: Bound, min: Bound, max: Bound, step: Bound, control: Schema.Boolean },
  String: { default: Schema.optional(Schema.String), multiline: Schema.Boolean, dynamicPrompts: Schema.Boolean },
  Boolean: { default: Schema.optional(Schema.Boolean) },
  Combo: {
    options: Schema.Array(Choice),
    default: Schema.optional(Choice),
    upload: Schema.optional(UploadKind),
    control: Schema.Boolean,
    multiselect: Schema.optional(Schema.Boolean),
    remote: Schema.optional(RemoteChoices),
    files: Schema.optional(Schema.Boolean),
    unlisted: Schema.optional(Unlisted)
  },
  DynamicCombo: { options: Schema.Array(DynamicOption) },
  DynamicGroup: {
    min: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    max: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    required: Schema.Record(Schema.String, Schema.Unknown),
    optional: Schema.Record(Schema.String, Schema.Unknown)
  },
  Autogrow: {
    names: AutogrowNames,
    min: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    template: Schema.Unknown,
    required: Schema.Boolean
  },
  Dynamic: { type: Schema.String },
  Opaque: { type: Schema.String }
})

/**
 * @since 0.0.0
 * @category models
 */
export type InputSpec = typeof InputSpec.Type

/**
 * One color of a gradient: where along it, from 0 to 1, and its red, green and
 * blue, from 0 to 255.
 *
 * @since 0.0.5
 * @category models
 */
export const ColorStop = Schema.Struct({
  offset: Schema.Finite,
  color: Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite])
})

/**
 * @since 0.0.5
 * @category models
 */
export type ColorStop = typeof ColorStop.Type

/**
 * How the editor shows an input's widget, where its class says so.
 *
 * - `label`: what it calls the input in place of its name. One that another adds
 *   (`expandedInputs`) always has a label: `codec` for `format.codec`, or with its
 *   row for a field of a DynamicGroup (`LoRA #2 strength`).
 * - `widget`: which widget it draws a number with: `slider`, `gradientslider`,
 *   `number`, `color`, or a name of the class's own.
 * - `stops`: the colors along a `gradientslider`.
 * - `on`, `off`: what a toggle shows in place of `true` and `false`.
 * - `placeholder`: what a text box says while it is empty.
 * - `row`: what each row of a DynamicGroup is called, such as `LoRA`.
 * - `hidden`: the widget keeps its value and is never shown.
 * - `advanced`: Nodes 2.0 shows the widget only when the node shows its
 *   advanced inputs. The classic look shows it like any other.
 *
 * @since 0.0.5
 * @category models
 */
export const InputDisplay = Schema.Struct({
  label: Schema.optional(Schema.String),
  widget: Schema.optional(Schema.String),
  stops: Schema.optional(Schema.Array(ColorStop)),
  on: Schema.optional(Schema.String),
  off: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  row: Schema.optional(Schema.String),
  hidden: Schema.optional(Schema.Boolean),
  advanced: Schema.optional(Schema.Boolean)
})

/**
 * @since 0.0.5
 * @category models
 */
export type InputDisplay = typeof InputDisplay.Type

/**
 * One input of a node class. `forceInput` means the editor shows it as a
 * socket, never a widget, although its type takes a value; an optional
 * input with `defaultInput` is shown the same way.
 *
 * `widgetType` names the widget the editor draws for the input when ComfyUI
 * names one: a painted mask (`PAINTER`) for a `STRING`, or the `FLOAT` widget
 * for an input that takes `FLOAT,INT`. `spec` is then the widget's kind, and
 * `socketType` the type the input was declared with (`FLOAT,INT`), which is
 * what links to it. `socketless` means that the input has a widget, whatever
 * its type, and is not meant to be linked; the editor gives it a socket all the
 * same. `display` is how the editor shows the widget, when the class says so.
 *
 * @since 0.0.0
 * @category models
 */
export const InputSlot = Schema.Struct({
  name: Schema.String,
  required: Schema.Boolean,
  forceInput: Schema.Boolean,
  tooltip: Schema.optional(Schema.String),
  widgetType: Schema.optional(Schema.String),
  socketType: Schema.optional(Schema.String),
  socketless: Schema.optional(Schema.Boolean),
  display: Schema.optional(InputDisplay),
  spec: InputSpec
})

/**
 * @since 0.0.0
 * @category models
 */
export type InputSlot = typeof InputSlot.Type

/**
 * One output of a node class. `isList` means it emits a list that ComfyUI
 * runs the next node once per item of. An output that gives what its node is
 * given has the type `*`, and `allowedTypes` when it can only be some types:
 * those of `ImageBlur` are `IMAGE` and `MASK`. ComfyUI checks neither.
 *
 * @since 0.0.0
 * @category models
 */
export const OutputSlot = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  allowedTypes: Schema.optional(Schema.Array(Schema.String)),
  isList: Schema.Boolean
})

/**
 * @since 0.0.0
 * @category models
 */
export type OutputSlot = typeof OutputSlot.Type

/**
 * A node class. `inputs` are in the order the editor builds them: required,
 * then optional, each in ComfyUI's `input_order`. `hidden` names the inputs
 * ComfyUI fills itself, such as `prompt` and `extra_pnginfo`. `description`
 * is the class's own description, when the server gives one. `apiNode` marks
 * one of ComfyUI's partner nodes, which runs a company's paid API in place of
 * the server (`api_node`). `deprecated` marks one kept only for the workflows
 * that already use it, which the editor's search leaves out by default.
 *
 * @since 0.0.0
 * @category models
 */
export const NodeSpec = Schema.Struct({
  classType: Schema.String,
  displayName: Schema.String,
  description: Schema.optional(Schema.String),
  module: Schema.String,
  outputNode: Schema.Boolean,
  apiNode: Schema.optional(Schema.Boolean),
  deprecated: Schema.optional(Schema.Boolean),
  inputs: Schema.Array(InputSlot),
  hidden: Schema.Array(Schema.String),
  outputs: Schema.Array(OutputSlot)
})

/**
 * @since 0.0.0
 * @category models
 */
export type NodeSpec = typeof NodeSpec.Type

// -----------------------------------------------------------------------------
// Reading ComfyUI's definitions
// -----------------------------------------------------------------------------

// An option that is on or off. The editor and ComfyUI ask only whether it is
// truthy, so a custom node's `1` or `"true"` is on.
const Flag = Schema.optional(
  Schema.Unknown.pipe(
    Schema.decodeTo(Schema.Boolean, {
      decode: SchemaGetter.transform((value) => Predicate.isTruthy(value)),
      encode: SchemaGetter.passthroughSubtype()
    })
  )
)

// ComfyUI sends the options as the class has them, so each is read on its own:
// one of another type counts as not given, and takes no other with it.
const RawOptions = Schema.Struct({
  default: Schema.optional(Schema.Unknown),
  min: typedField(Schema.Finite),
  max: typedField(Schema.Finite),
  step: typedField(Schema.Finite),
  control_after_generate: Schema.optional(Schema.Unknown),
  forceInput: Flag,
  defaultInput: Flag,
  dynamicPrompts: Flag,
  multiline: Flag,
  options: typedField(Schema.Array(Schema.Unknown)),
  image_upload: Flag,
  video_upload: Flag,
  animated_image_upload: Flag,
  audio_upload: Flag,
  file_upload: Flag,
  widgetType: typedField(Schema.String),
  socketless: Flag,
  multiselect: Flag,
  remote: Schema.optional(Schema.Unknown),
  template: Schema.optional(Schema.Unknown)
})

type RawOptions = typeof RawOptions.Type

// A MatchType input's template, as the editor reads it; one it cannot read
// makes a socket of any type.
const decodeMatchTemplate = Schema.decodeUnknownOption(
  Schema.Struct({ template_id: Schema.optional(Schema.Unknown), allowed_types: Schema.String })
)

type Combo = Extract<InputSpec, { readonly _tag: "Combo" }>

const RawHead = Schema.Union([Schema.String, Schema.Array(Schema.Unknown)])

// A class can give options that are no object, or more after them, which
// neither ComfyUI nor the editor reads.
const decodeRawInput = Schema.decodeUnknownOption(
  Schema.TupleWithRest(
    Schema.Tuple([
      RawHead,
      Schema.optionalKey(RawOptions.pipe(Schema.catchDecoding(() => Effect.succeedSome<RawOptions>({}))))
    ]),
    [Schema.Unknown]
  )
)

const RawGroup = NullAsMissing(Schema.Record(Schema.String, Schema.Unknown))

// `["COMFY_DYNAMICCOMBO_V3", { options: [{ key, inputs: { required, optional } }] }]`.
const decodeRawDynamicCombo = Schema.decodeUnknownOption(
  Schema.TupleWithRest(
    Schema.Tuple([
      Schema.Literal("COMFY_DYNAMICCOMBO_V3"),
      Schema.Struct({
        options: Schema.Array(
          Schema.Struct({
            key: Schema.String,
            inputs: NullAsMissing(Schema.Struct({ required: RawGroup, optional: RawGroup }))
          })
        )
      })
    ]),
    [Schema.Unknown]
  )
)

// `["COMFY_DYNAMICGROUP_V3", { template: { required, optional }, min, max }]`;
// ComfyUI takes from `min` (0 when left out) to `max` (20 when left out) rows.
const decodeRawDynamicGroup = Schema.decodeUnknownOption(
  Schema.TupleWithRest(
    Schema.Tuple([
      Schema.Literal("COMFY_DYNAMICGROUP_V3"),
      Schema.Struct({
        template: Schema.Struct({ required: RawGroup, optional: RawGroup }),
        min: NullAsMissing(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
        max: NullAsMissing(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)))
      })
    ]),
    [Schema.Unknown]
  )
)

// ComfyUI's `_DynamicGroup._MaxRows`: the most rows a group takes when its
// spec names no `max`.
const maxGroupRows = 20

// `["COMFY_AUTOGROW_V3", { template: { input: { required | optional: { name:
// spec } }, min, prefix, max | names } }]`, as `Autogrow._AutogrowTemplate`
// writes it. ComfyUI reads `names` when the template has them, and `prefix`
// otherwise.
const decodeRawAutogrow = Schema.decodeUnknownOption(
  Schema.TupleWithRest(
    Schema.Tuple([
      Schema.Literal("COMFY_AUTOGROW_V3"),
      Schema.Struct({
        template: Schema.Struct({
          input: Schema.Record(Schema.String, Schema.Unknown),
          min: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
          names: NullAsMissing(Schema.Array(Schema.String)),
          prefix: NullAsMissing(Schema.String),
          max: NullAsMissing(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)))
        })
      })
    ]),
    [Schema.Unknown]
  )
)

const decodeRawGroup = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))

// The input an Autogrow copies, and whether its copies can be required: the
// first input of the first group of the template that has one, as ComfyUI's
// `Autogrow._expand_schema_for_dynamic` takes it. Only one in `required` makes
// the first `min` copies required.
const autogrowTemplate = (
  input: Readonly<Record<string, unknown>>
): Option.Option<{ readonly template: unknown; readonly required: boolean }> =>
  Array.findFirst(Record.toEntries(input), ([group, inputs]) =>
    Option.flatMap(decodeRawGroup(inputs), (named) =>
      Option.map(Array.head(Record.values(named)), (template) => ({ template, required: group === "required" }))
    )
  )

const decodeFinite = Schema.decodeUnknownOption(Schema.Finite)
const decodeString = Schema.decodeUnknownOption(Schema.String)
const decodeBoolean = Schema.decodeUnknownOption(Schema.Boolean)
const decodeChoice = Schema.decodeUnknownOption(Choice)

// ComfyUI's dynamic V3 input types. `COMFY_MATCHTYPE_V3` is not one: it is a
// link whose type follows another input's.
const matchType = "COMFY_MATCHTYPE_V3"

const linkTypes = (type: string): ReadonlyArray<string> => {
  const types = Array.filter(
    Array.map(String.split(type, ","), (part) => String.trim(part)),
    (part) => part !== ""
  )
  return Array.isReadonlyArrayNonEmpty(types) ? types : ["*"]
}

const dynamicTypes: ReadonlyArray<string> = [
  "COMFY_AUTOGROW_V3",
  "COMFY_DYNAMICCOMBO_V3",
  "COMFY_DYNAMICSLOT_V3",
  "COMFY_DYNAMICGROUP_V3"
]

// The editor adds a "control after generate" widget when the option is
// truthy (anything but `false` or `""`), and to an INT named `seed` or
// `noise_seed` unless the option is falsy.
const hasControl = (options: RawOptions, seedName: boolean): boolean =>
  Predicate.isNotNullish(options.control_after_generate) ? Predicate.isTruthy(options.control_after_generate) : seedName

const decodeControlMode = Schema.decodeUnknownOption(ControlMode)

// The mode an INT's control widget starts in: the one the option names, or
// `randomize` for `true`, for a seed named so, and for any other text (a
// group node's name for the widget).
const controlModeOf = (options: RawOptions): ControlMode =>
  Option.getOrElse(decodeControlMode(options.control_after_generate), () => "randomize")

// The option that marks each kind, in the order they are tried. An animated
// image uploads like any other image.
const uploadOptions: ReadonlyArray<readonly [option: keyof RawOptions, kind: UploadKind]> = [
  ["animated_image_upload", "image"],
  ["image_upload", "image"],
  ["video_upload", "video"],
  ["audio_upload", "audio"],
  ["file_upload", "model"]
]

const uploadOf = (options: RawOptions): UploadKind | undefined =>
  Option.getOrUndefined(
    Array.findFirst(uploadOptions, ([option, kind]) => (options[option] === true ? Option.some(kind) : Option.none()))
  )

// The types whose value ComfyUI checks, and the editor's widgets for them.
const valueTypes: ReadonlyArray<string> = ["INT", "FLOAT", "STRING", "BOOLEAN", "COMBO"]

// The number next to `bound` toward zero: the next one JavaScript holds.
const towardZero = (bound: number): number => {
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, bound)
  view.setBigUint64(0, view.getBigUint64(0) - 1n)
  return view.getFloat64(0)
}

// A bound past 2^53 reads from JSON as the nearest number JavaScript holds,
// which can lie past the bound ComfyUI checks: its largest seed, 2^64 - 1,
// reads as 2^64. Such a bound is read as the number next to it toward zero
// (2^64 - 2048), which lies within ComfyUI's, so a value checked against it
// passes ComfyUI's check too.
const within = (bound: number | undefined, side: "min" | "max"): number | undefined =>
  bound !== undefined && (side === "max" ? bound > Number.MAX_SAFE_INTEGER : bound < Number.MIN_SAFE_INTEGER)
    ? towardZero(bound)
    : bound

// Whether a widget of another type stands for the input's own.
const isShownAs = (
  head: typeof RawHead.Type,
  options: RawOptions
): options is RawOptions & { readonly widgetType: string } =>
  Predicate.isString(head) && options.widgetType !== undefined && Array.contains(valueTypes, options.widgetType)

const specOf = (name: string, head: typeof RawHead.Type, options: RawOptions): InputSpec => {
  const bounds = {
    min: within(options.min, "min"),
    max: within(options.max, "max"),
    step: options.step
  }
  // An input of several types, such as `FLOAT,INT`, takes the value of the
  // widget `widgetType` names. A widget of the editor's own, such as a painted
  // mask (`PAINTER`) for a `STRING`, still sends the input's type.
  const shown = isShownAs(head, options) ? options.widgetType : head
  return Match.value(shown).pipe(
    Match.withReturnType<InputSpec>(),
    Match.when("INT", () => {
      const int = { default: Option.getOrUndefined(decodeFinite(options.default)), ...bounds }
      return hasControl(options, name === "seed" || name === "noise_seed")
        ? InputSpec.cases.Int.make({ ...int, control: true, controlMode: controlModeOf(options) })
        : InputSpec.cases.Int.make({ ...int, control: false })
    }),
    Match.when("FLOAT", () =>
      InputSpec.cases.Float.make({
        default: Option.getOrUndefined(decodeFinite(options.default)),
        ...bounds,
        control: hasControl(options, false)
      })
    ),
    Match.when("STRING", () =>
      InputSpec.cases.String.make({
        default: Option.getOrUndefined(decodeString(options.default)),
        multiline: options.multiline === true,
        dynamicPrompts: options.dynamicPrompts === true
      })
    ),
    Match.when("BOOLEAN", () =>
      InputSpec.cases.Boolean.make({ default: Option.getOrUndefined(decodeBoolean(options.default)) })
    ),
    Match.when("COMBO", () => comboOf(options.options ?? [], options)),
    // A socket of the types its template allows (`IMAGE,MASK`, or `*`), as
    // the editor draws it; what is linked to it sets its outputs' type.
    Match.when(matchType, () =>
      InputSpec.cases.Link.make({
        types: Option.match(decodeMatchTemplate(options.template), {
          onNone: () => ["*"],
          onSome: (template) => linkTypes(template.allowed_types)
        })
      })
    ),
    // Any other type: a socket for a link, of one type or several, with the
    // value of the editor's own widget for it, if it draws one.
    Match.when(Match.string, (type) =>
      Array.contains(dynamicTypes, type)
        ? InputSpec.cases.Dynamic.make({ type })
        : InputSpec.cases.Link.make({
            types: linkTypes(type),
            ...(Predicate.isNullish(options.default) ? {} : { default: options.default })
          })
    ),
    // A list of choices, the older way to declare a combo.
    Match.orElse((choices) => comboOf(choices, options))
  )
}

const decodeRemote = Schema.decodeUnknownOption(Schema.Struct({ route: Schema.String, refresh_button: Flag }))

// A MultiCombo is marked by `multiselect`, which ComfyUI checks a list by. ComfyUI
// takes whatever is listed, so an object or a list among the choices is a value too.
const comboOf = (options: ReadonlyArray<unknown>, raw: RawOptions): InputSpec =>
  Option.match(Option.all(Array.map(options, (option) => decodeChoice(option))), {
    onNone: () => InputSpec.cases.Opaque.make({ type: "unknown" }),
    onSome: (choices) =>
      InputSpec.cases.Combo.make({
        options: choices,
        default: Option.getOrUndefined(decodeChoice(raw.default)),
        upload: uploadOf(raw),
        control: hasControl(raw, false),
        ...(raw.multiselect === true ? { multiselect: true } : {}),
        ...Record.getSomes({
          remote: Option.map(decodeRemote(raw.remote), ({ refresh_button, route }) => ({
            route,
            refreshButton: refresh_button === true
          }))
        })
      })
  })

/**
 * Reads one raw input spec, such as `["INT", { "min": 1 }]`. An option that is
 * not of its own type (a `min` that is a text) counts as not given, and a spec
 * it cannot read at all becomes `Opaque`, so one odd custom node does not hide
 * the rest.
 *
 * **Example** (Reading an input with its range, and one it cannot read)
 *
 * ```ts import.meta.vitest
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const steps = NodeSpec.inputSlot("steps", ["INT", { default: 20, min: 1, max: 10000 }], true)
 *
 * steps.spec // => { _tag: "Int", default: 20, min: 1, max: 10000, step: undefined, control: false }
 * NodeSpec.inputSlot("odd", 42, false).spec // => { _tag: "Opaque", type: "unknown" }
 * ```
 *
 * @since 0.0.0
 * @category decoding
 */
export const inputSlot = (name: string, raw: unknown, required: boolean): InputSlot => ({
  ...Option.match(dynamicSpec(raw), {
    onSome: (spec) => ({ name, required, forceInput: false, spec }),
    onNone: () => plainInputSlot(name, raw, required)
  }),
  tooltip: Option.getOrUndefined(tooltipOf(raw)),
  ...Record.getSomes({ display: displayOf(raw) })
})

// The tooltip and the display are read apart from the rest of the options, so
// that an odd one does not make the input unreadable.
const decodeRawTooltip = Schema.decodeUnknownOption(
  Schema.TupleWithRest(Schema.Tuple([Schema.Unknown, Schema.Struct({ tooltip: Schema.String })]), [Schema.Unknown])
)

const tooltipOf = (raw: unknown): Option.Option<string> =>
  Option.map(decodeRawTooltip(raw), ([, { tooltip }]) => tooltip)

const decodeRawDisplay = Schema.decodeUnknownOption(
  Schema.TupleWithRest(
    Schema.Tuple([
      Schema.Unknown,
      Schema.Struct({
        display_name: typedField(Schema.String),
        display: typedField(Schema.String),
        gradient_stops: typedField(Schema.Array(ColorStop)),
        label_on: typedField(Schema.String),
        label_off: typedField(Schema.String),
        placeholder: typedField(Schema.String),
        group_name: typedField(Schema.String),
        hidden: Flag,
        advanced: Flag
      })
    ]),
    [Schema.Unknown]
  )
)

// How the class asks for the input's widget to be shown, none when it does
// not say.
const displayOf = (raw: unknown): Option.Option<InputDisplay> =>
  Option.filter(
    Option.map(decodeRawDisplay(raw), ([, options]): InputDisplay => ({
      ...(options.display_name === undefined ? {} : { label: options.display_name }),
      ...(options.display === undefined ? {} : { widget: options.display }),
      ...(options.gradient_stops === undefined ? {} : { stops: options.gradient_stops }),
      ...(options.label_on === undefined ? {} : { on: options.label_on }),
      ...(options.label_off === undefined ? {} : { off: options.label_off }),
      ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
      ...(options.group_name === undefined ? {} : { row: options.group_name }),
      ...(options.hidden === true ? { hidden: true } : {}),
      ...(options.advanced === true ? { advanced: true } : {})
    })),
    (display) => Array.isReadonlyArrayNonEmpty(Struct.keys(display))
  )

// A DynamicCombo with its options, a DynamicGroup with its fields, or an
// Autogrow with its template.
const dynamicSpec = (raw: unknown): Option.Option<InputSpec> =>
  Option.firstSomeOf<InputSpec>([
    Option.map(decodeRawDynamicCombo(raw), ([, { options }]) =>
      InputSpec.cases.DynamicCombo.make({
        options: Array.map(options, (option) => ({
          key: option.key,
          required: option.inputs?.required ?? {},
          optional: option.inputs?.optional ?? {}
        }))
      })
    ),
    Option.map(decodeRawDynamicGroup(raw), ([, { max, min, template }]) =>
      InputSpec.cases.DynamicGroup.make({
        min: min ?? 0,
        max: max ?? maxGroupRows,
        required: template.required ?? {},
        optional: template.optional ?? {}
      })
    ),
    Option.flatMap(decodeRawAutogrow(raw), ([, { template }]) =>
      Option.flatMap(autogrowTemplate(template.input), ({ required, template: input }) =>
        Option.map(autogrowNamesOf(template), (names) =>
          InputSpec.cases.Autogrow.make({ names, min: template.min, template: input, required })
        )
      )
    )
  ])

// How an Autogrow names its inputs: by `names` when the template lists them,
// else by `prefix` up to `max`, as ComfyUI reads them; none without either.
const autogrowNamesOf = (template: {
  readonly names?: ReadonlyArray<string> | undefined
  readonly prefix?: string | undefined
  readonly max?: number | undefined
}): Option.Option<AutogrowNames> =>
  template.names !== undefined
    ? Option.some(AutogrowNames.cases.Names.make({ names: template.names }))
    : template.prefix !== undefined && template.max !== undefined
      ? Option.some(AutogrowNames.cases.Prefix.make({ prefix: template.prefix, max: template.max }))
      : Option.none()

/**
 * The names of the inputs an Autogrow grows, in order: `<prefix>0` up to
 * `<prefix><max - 1>`, or its list of names. Each is given under the
 * Autogrow's own name (`images.image0`).
 *
 * **Example** (Naming the inputs of both kinds of Autogrow)
 *
 * ```ts import.meta.vitest
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * NodeSpec.autogrowNames(NodeSpec.AutogrowNames.cases.Prefix.make({ prefix: "image", max: 3 })) // => ["image0", "image1", "image2"]
 * NodeSpec.autogrowNames(NodeSpec.AutogrowNames.cases.Names.make({ names: ["a", "b"] })) // => ["a", "b"]
 * ```
 *
 * @since 0.0.4
 * @category decoding
 */
export const autogrowNames = (names: AutogrowNames): ReadonlyArray<string> =>
  AutogrowNames.match(names, {
    Prefix: ({ max, prefix }) => Array.makeBy(max, (index) => `${prefix}${index}`),
    Names: ({ names: listed }) => listed
  })

// The inputs of `fields`, each named under `prefix`: the required ones, then
// the optional ones.
const fieldInputs = (
  prefix: string,
  fields: { readonly required: Readonly<Record<string, unknown>>; readonly optional: Readonly<Record<string, unknown>> }
): ReadonlyArray<InputSlot> => [
  ...Array.map(Record.toEntries(fields.required), ([name, raw]) => inputSlot(`${prefix}.${name}`, raw, true)),
  ...Array.map(Record.toEntries(fields.optional), ([name, raw]) => inputSlot(`${prefix}.${name}`, raw, false))
]

// The fields of one row of a group. The editor puts the row before each label,
// and names a group after its input when the class does not
// (`dynamicGroupWidget.ts`).
const rowInputs = (
  { display, name }: InputSlot,
  row: number,
  group: Extract<InputSpec, { readonly _tag: "DynamicGroup" }>
): ReadonlyArray<InputSlot> => {
  const prefix = `${name}.${row}`
  return Array.map(fieldInputs(prefix, group), (field) => {
    const own = field.display?.label ?? String.slice(field.name, prefix.length + 1)
    return { ...field, display: { ...field.display, label: `${display?.row ?? name} #${row + 1} ${own}` } }
  })
}

// The editor calls an input of an option or an Autogrow by its own name there,
// whatever its class says (`dynamicWidgets.ts`, ComfyUI_frontend 1.61.13).
const calledUnder = (prefix: string, slot: InputSlot): InputSlot => ({
  ...slot,
  display: { ...slot.display, label: String.slice(slot.name, prefix.length + 1) }
})

// How many rows the editor holds for a group given `count`: at least `min`,
// and `min` when the count is not a number (`dynamicGroupWidget.ts`,
// ComfyUI_frontend 1.59.6). It refuses to load more rows than it allocates:
// 256, and no more than 4096 widgets' worth, 3 a field and 1 a row
// (`dynamicGroupDiagnostics.ts`). A count past that reads as that many, so a
// corrupt one allocates no more.
const rowCount = (group: Extract<InputSpec, { readonly _tag: "DynamicGroup" }>, count: unknown): number => {
  const fields = Record.size({ ...group.required, ...group.optional })
  const allocated = Math.min(256, Math.floor(4096 / (fields * 3 + 1)))
  const held = Option.match(decodeFinite(count), {
    onNone: () => group.min,
    onSome: (rows) => Math.max(group.min, Math.trunc(rows))
  })
  return Math.min(allocated, held)
}

/**
 * The inputs a dynamic input adds for the value it holds, each named under
 * it. A DynamicCombo holding a key adds the option's inputs (`format` holding
 * `auto` adds `format.codec`), and none for a key that is not one of its
 * options. A DynamicGroup holding a count adds a row of its fields for each
 * row the editor holds for it (`loras.0.strength`, `loras.1.strength`): at
 * least `min`, `min` for a count that is not a number, and no more than the
 * editor allocates (256, fewer for a group of many fields). Each adds the
 * required inputs, then the optional ones. An Autogrow, which holds no value,
 * adds every input it can grow (`images.image0`, `images.image1`, ...), the
 * first `min` of them required when its template is. Any other input adds
 * none.
 *
 * **Example** (Naming the inputs an option and a group's rows add)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const auto = { key: "auto", inputs: { required: { codec: [["h264", "vp9"]] }, optional: { crf: ["INT"] } } }
 * const format = NodeSpec.inputSlot("format", ["COMFY_DYNAMICCOMBO_V3", { options: [auto, { key: "copy" }] }], true)
 *
 * Array.map(NodeSpec.expandedInputs(format, "auto"), (slot) => slot.name) // => ["format.codec", "format.crf"]
 * NodeSpec.expandedInputs(format, "gif") // => []
 *
 * const template = { required: { strength: ["FLOAT"] } }
 * const loras = NodeSpec.inputSlot("loras", ["COMFY_DYNAMICGROUP_V3", { template, min: 1 }], true)
 *
 * Array.map(NodeSpec.expandedInputs(loras, 2), (slot) => slot.name) // => ["loras.0.strength", "loras.1.strength"]
 * Array.map(NodeSpec.expandedInputs(loras, 0), (slot) => slot.name) // => ["loras.0.strength"]
 *
 * const image = { template: { input: { required: { image: ["IMAGE"] } }, prefix: "image", min: 1, max: 2 } }
 * const images = NodeSpec.inputSlot("images", ["COMFY_AUTOGROW_V3", image], true)
 *
 * Array.map(NodeSpec.expandedInputs(images, undefined), (slot) => [slot.name, slot.required]) // => [["images.image0", true], ["images.image1", false]]
 * ```
 *
 * @since 0.0.5
 * @category decoding
 */
export const expandedInputs = (slot: InputSlot, value: unknown): ReadonlyArray<InputSlot> =>
  InputSpec.match(slot.spec, {
    DynamicCombo: ({ options }) =>
      Option.match(
        Array.findFirst(options, (option) => option.key === value),
        {
          onNone: () => [],
          onSome: (option) => Array.map(fieldInputs(slot.name, option), (input) => calledUnder(slot.name, input))
        }
      ),
    DynamicGroup: (group) => {
      const rows = rowCount(group, value)
      // `Array.makeBy` makes at least one.
      return rows > 0 ? Array.flatten(Array.makeBy(rows, (row) => rowInputs(slot, row, group))) : []
    },
    // ComfyUI gives each copy the template's options, and makes a widget's a
    // socket (`force_input`), as the template it sends already says.
    Autogrow: ({ min, names, required, template }) =>
      Array.map(autogrowNames(names), (name, index) =>
        calledUnder(slot.name, inputSlot(`${slot.name}.${name}`, template, required && index < min))
      ),
    Link: () => [],
    Int: () => [],
    Float: () => [],
    String: () => [],
    Boolean: () => [],
    Combo: () => [],
    Dynamic: () => [],
    Opaque: () => []
  })

const plainInputSlot = (name: string, raw: unknown, required: boolean): InputSlot =>
  Option.match(decodeRawInput(raw), {
    onNone: () => ({
      name,
      required,
      forceInput: false,
      spec: InputSpec.cases.Opaque.make({ type: "unknown" })
    }),
    onSome: ([head, options = {}]) => ({
      name,
      required,
      forceInput: options.forceInput === true || (!required && options.defaultInput === true),
      ...(options.widgetType === undefined ? {} : { widgetType: options.widgetType }),
      ...(Predicate.isString(head) && isShownAs(head, options) && head !== options.widgetType
        ? { socketType: Array.join(linkTypes(head), ",") }
        : {}),
      ...(options.socketless === true ? { socketless: true } : {}),
      spec: specOf(name, head, options)
    })
  })

// The names in `order` that the group has, then the group's other names.
const ordered = (group: Readonly<Record<string, unknown>>, order: ReadonlyArray<string> | null | undefined) =>
  Array.union(
    Array.filter(order ?? [], (name) => Record.has(group, name)),
    Record.keys(group)
  )

// What ComfyUI's own classes do with a choice input that their definitions do
// not say, by class and input (ComfyUI 0.50.0). `files`: the class lists names
// of its own besides the files it finds, so that without a file the list reads
// as a fixed one. `unlisted`: its `VALIDATE_INPUTS` takes the place of
// ComfyUI's check that the value is in the list.
const unsaid: Readonly<Record<string, Readonly<Record<string, Pick<Combo, "files" | "unlisted">>>>> = {
  VAELoader: { vae_name: { files: true } },
  TrainLoraNode: { existing_lora: { files: true } },
  LoadLatent: { latent: { unlisted: "inputFile" } },
  CustomCombo: { choice: { unlisted: "any" } },
  SelectModelDevice: { device: { unlisted: "any" } },
  SelectCLIPDevice: { device: { unlisted: "any" } },
  SelectVAEDevice: { device: { unlisted: "any" } },
  ModelAttentionBackend: { attention: { unlisted: "any" } }
}

const withUnsaid = (classType: string, slot: InputSlot): InputSlot =>
  InputSpec.guards.Combo(slot.spec)
    ? Option.match(
        Option.flatMap(Record.get(unsaid, classType), (inputs) => Record.get(inputs, slot.name)),
        { onNone: () => slot, onSome: (marks) => ({ ...slot, spec: { ...slot.spec, ...marks } }) }
      )
    : slot

type RawFields = Readonly<Record<"required" | "optional", Readonly<Record<string, unknown>>>>

const rawInputs = ({ optional, required }: RawFields): ReadonlyArray<unknown> =>
  Array.appendAll(Record.values(required), Record.values(optional))

// The inputs that a dynamic input can add, as the class defines them.
const heldBy = (raw: unknown): ReadonlyArray<unknown> =>
  Option.match(dynamicSpec(raw), {
    onNone: () => [],
    onSome: (spec) =>
      InputSpec.guards.DynamicCombo(spec)
        ? Array.flatMap(spec.options, (option) => rawInputs(option))
        : InputSpec.guards.DynamicGroup(spec)
          ? rawInputs(spec)
          : InputSpec.guards.Autogrow(spec)
            ? [spec.template]
            : []
  })

// The types that the inputs of a MatchType template take, and so the outputs
// that follow it can have. Not when it allows any.
const allowedBy = (template: string, inputs: ReadonlyArray<unknown>): Option.Option<ReadonlyArray<string>> =>
  Array.findFirst(inputs, (raw) =>
    decodeRawInput(raw).pipe(
      Option.filter(([head]) => head === matchType),
      Option.flatMap(([, options]) => decodeMatchTemplate(options?.template)),
      Option.filter(({ template_id }) => template_id === template),
      Option.map(({ allowed_types }) => linkTypes(allowed_types)),
      Option.filter((types) => !Array.contains(types, "*")),
      Option.orElse(() => allowedBy(template, heldBy(raw)))
    )
  )

/**
 * Reads one node class from `GET /api/object_info`.
 *
 * **Example** (Reading a node class)
 *
 * ```ts import.meta.vitest
 * import { Array } from "effect"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const latent = NodeSpec.fromDefinition("EmptyLatentImage", {
 *   name: "EmptyLatentImage",
 *   display_name: "Empty Latent Image",
 *   input: { required: { width: ["INT", { default: 512 }], height: ["INT", { default: 512 }] } },
 *   output: ["LATENT"]
 * })
 *
 * latent.displayName // => "Empty Latent Image"
 * Array.map(latent.inputs, (slot) => slot.name) // => ["width", "height"]
 * latent.outputs // => [{ name: "LATENT", type: "LATENT", isList: false }]
 * ```
 *
 * @since 0.0.0
 * @category decoding
 */
export const fromDefinition = (classType: string, definition: NodeDefinition): NodeSpec => {
  const required = definition.input.required ?? {}
  const optional = definition.input.optional ?? {}
  const slot = (name: string, raw: unknown, isRequired: boolean) =>
    withUnsaid(classType, inputSlot(name, raw, isRequired))
  return {
    classType,
    displayName: definition.display_name ?? definition.name,
    description: definition.description ?? undefined,
    module: definition.python_module ?? "nodes",
    outputNode: definition.output_node === true,
    ...(definition.api_node === true ? { apiNode: true } : {}),
    ...(definition.deprecated === true ? { deprecated: true } : {}),
    inputs: Array.appendAll(
      Array.map(ordered(required, definition.input_order?.required), (name) => slot(name, required[name], true)),
      Array.map(ordered(optional, definition.input_order?.optional), (name) => slot(name, optional[name], false))
    ),
    hidden: Record.keys(definition.input.hidden ?? {}),
    outputs: Array.map(definition.output, (raw, index) => {
      const declared = Predicate.isString(raw) ? raw : "COMBO"
      const allowedTypes = Option.flatMap(
        Option.filter(Array.get(definition.output_matchtypes ?? [], index), (template) =>
          Predicate.isNotNull(template)
        ),
        (template) => allowedBy(template, rawInputs({ required, optional }))
      )
      return {
        name: Option.getOrElse(Array.get(definition.output_name ?? [], index), () => declared),
        // A MatchType output gives what is linked to its inputs; the editor
        // draws it as `*`, which links to any input.
        type: declared === matchType ? "*" : declared,
        ...(Option.isSome(allowedTypes) ? { allowedTypes: allowedTypes.value } : {}),
        isList: Option.contains(Array.get(definition.output_is_list ?? [], index), true)
      }
    })
  }
}

/**
 * Reads every node class in a `GET /api/object_info` answer.
 *
 * **Example** (Reading what the server sends)
 *
 * ```ts import.meta.vitest
 * import { Schema } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 *
 * specs.CheckpointLoaderSimple?.displayName // => "Load Checkpoint"
 * specs.SaveImage?.hidden // => ["prompt", "extra_pnginfo"]
 * ```
 *
 * @since 0.0.0
 * @category decoding
 */
export const fromObjectInfo = (objectInfo: ObjectInfo): Record<string, NodeSpec> =>
  Record.map(objectInfo, (definition, classType) => fromDefinition(classType, definition))

// -----------------------------------------------------------------------------
// Values
// -----------------------------------------------------------------------------

// A list as a prompt holds it, `{ "__value__": [...] }`, as the editor sends
// it: a bare list reads as a link. It is taken so, or as `given`: the list
// itself, or one of its items for a list of one.
const listValue = <A>(
  list: Schema.Codec<ReadonlyArray<A>>,
  given: Schema.Codec<A | ReadonlyArray<A>>
): Schema.Codec<unknown, unknown> => {
  // One item where a list goes is an object without the key, which its absence alone would not explain.
  const messageMissingKey = "Expected a list, or an object with one here"
  const sent = Schema.Struct({ __value__: list.pipe(Schema.annotateKey({ messageMissingKey })) })
  return Schema.Union([
    sent,
    given.pipe(
      Schema.decodeTo(sent, {
        decode: SchemaGetter.transform((one) => ({ __value__: Array.ensure(one) })),
        encode: SchemaGetter.transform(({ __value__: items }) => items)
      })
    )
  ])
}

const comboValue = ({ multiselect, options, unlisted }: Combo): Schema.Codec<unknown, unknown> => {
  const choice = unlisted === "any" ? Choice : oneOf(options)
  const list = Schema.Array(choice).check(isNoLink)
  // One choice, for a MultiCombo, is a list of it.
  return multiselect === true ? listValue(list, Schema.Union([choice, list])) : choice
}

/**
 * The schema a value for this input must pass, the same checks ComfyUI makes
 * when it validates a prompt: an integer or a finite number within `min` and
 * `max`, a string, a boolean, or one of a choice list (a DynamicCombo's
 * option keys too). `None` when the input takes no value (a link of most types,
 * another dynamic input or an unreadable input).
 *
 * A link takes a list where ComfyUI does: one of JSON for an `ARRAY` or for
 * `BOUNDING_BOXES`, and of colors for `COLORS`. So does a `multiselect` choice
 * list, of its choices, and it takes a single one too. Decoding gives the list as
 * a prompt holds it, `{ "__value__": [...] }`, which they take as well. A choice
 * list whose class takes values that are not in it (`unlisted: "any"`) takes any
 * text or number.
 *
 * An integer can be past 2^53, as ComfyUI's seeds go to 2^64 - 1. JavaScript
 * holds such a number only to the nearest one it can, as in the editor, so
 * `inputSlot` reads a bound that far out as the nearest number within it:
 * the largest seed's `max` reads as 2^64 - 2048, and this check refuses 2^64,
 * which ComfyUI refuses too.
 *
 * **Example** (Checking a value before it is sent)
 *
 * ```ts import.meta.vitest
 * import { Option, Schema } from "effect"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const steps = NodeSpec.InputSpec.cases.Int.make({ min: 1, control: false })
 * const schema = Option.getOrThrow(NodeSpec.valueSchema(steps))
 *
 * Schema.is(schema)(30) // => true
 * Schema.is(schema)(0) // => false
 * Schema.is(schema)(2.5) // => false
 * NodeSpec.valueSchema(NodeSpec.InputSpec.cases.Link.make({ types: ["MODEL"] })) // => Option.none()
 * ```
 *
 * @since 0.0.0
 * @category values
 */
export const valueSchema = (spec: InputSpec): Option.Option<Schema.Codec<unknown, unknown>> =>
  InputSpec.match(spec, {
    Int: (int) => Option.some(bounded(Integer, int)),
    Float: (float) => Option.some(bounded(Schema.Finite, float)),
    String: () => Option.some(Schema.String),
    Boolean: () => Option.some(Schema.Boolean),
    Combo: (combo) => Option.some(comboValue(combo)),
    DynamicCombo: ({ options }) => Option.some(Schema.Literals(Array.map(options, (option) => option.key))),
    DynamicGroup: () => Option.none(),
    Autogrow: () => Option.none(),
    Link: () =>
      Option.map(linkValueSchema(typeOf(spec)), (list) =>
        // What is no list at all is told so, without the two forms a list can have.
        listValue(list, list).annotate({ message: "Expected a list" })
      ),
    Dynamic: () => Option.none(),
    Opaque: () => Option.none()
  })

/**
 * The type that ComfyUI has for what a spec describes, a list of them for a
 * link that takes several.
 *
 * **Example** (Naming a type)
 *
 * ```ts import.meta.vitest
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * NodeSpec.typeOf(NodeSpec.InputSpec.cases.Int.make({ default: 20, control: false })) // => "INT"
 * NodeSpec.typeOf(NodeSpec.InputSpec.cases.Link.make({ types: ["IMAGE", "MASK"] })) // => "IMAGE,MASK"
 * ```
 *
 * @since 0.0.5
 * @category values
 */
export const typeOf = (spec: InputSpec): string =>
  InputSpec.match(spec, {
    Link: ({ types }) => Array.join(types, ","),
    Int: () => "INT",
    Float: () => "FLOAT",
    String: () => "STRING",
    Boolean: () => "BOOLEAN",
    Combo: () => "COMBO",
    DynamicCombo: () => "COMFY_DYNAMICCOMBO_V3",
    DynamicGroup: () => "COMFY_DYNAMICGROUP_V3",
    Autogrow: () => "COMFY_AUTOGROW_V3",
    Dynamic: ({ type }) => type,
    Opaque: ({ type }) => type
  })

/**
 * The type of an input's socket: every type it takes, though its widget is of
 * one (`FLOAT,INT` shown as `FLOAT`).
 *
 * @since 0.0.5
 * @category values
 */
export const socketType = (slot: InputSlot): string => slot.socketType ?? typeOf(slot.spec)

/**
 * Whether the input takes a value, which `valueSchema` has the schema of. The
 * editor saves each of these as a widget, but for a link of a type it only has a
 * socket for, such as an `ARRAY`, where ComfyUI takes a list all the same. A
 * template can set each but a DynamicCombo, whose option it cannot switch yet. A
 * DynamicGroup takes none: the editor saves how many rows it holds, and sends
 * the rows' fields. Nor does an Autogrow: only its copies take links or values.
 *
 * **Example** (Telling a value from a link)
 *
 * ```ts import.meta.vitest
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * NodeSpec.takesValue(NodeSpec.InputSpec.cases.Int.make({ default: 20, control: false })) // => true
 * NodeSpec.takesValue(NodeSpec.InputSpec.cases.Link.make({ types: ["MODEL"] })) // => false
 * NodeSpec.takesValue(NodeSpec.InputSpec.cases.Link.make({ types: ["ARRAY"] })) // => true
 * ```
 *
 * @since 0.0.0
 * @category values
 */
export const takesValue = (spec: InputSpec): boolean =>
  // The same answer as `valueSchema`, without building the schema: a choice
  // list's schema holds every choice, and the editor's converter asks this
  // for each input of each node.
  InputSpec.match(spec, {
    Int: () => true,
    Float: () => true,
    String: () => true,
    Boolean: () => true,
    Combo: () => true,
    DynamicCombo: () => true,
    DynamicGroup: () => false,
    Autogrow: () => false,
    Link: () => Option.isSome(linkValueSchema(typeOf(spec))),
    Dynamic: () => false,
    Opaque: () => false
  })

// A list as JSON, by itself or as a prompt holds it.
const listFromText = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([Schema.Array(Schema.Json), Schema.Struct({ __value__: Schema.Array(Schema.Json) })])
  )
)

const numberFromText = (text: string): unknown => Option.getOrElse(DecimalText.decode(text), () => text)

const booleans: Readonly<Record<string, boolean>> = { true: true, false: false }

/**
 * Reads a value typed as text (a command-line flag) the way the input takes
 * it: a number for `Int` and `Float`, `true` or `false` for `Boolean`, the
 * matching choice for `Combo` (whose choices can be numbers), a JSON list for a
 * `Combo` that takes several or a `Link` that takes a list, and the text itself
 * otherwise. Text that does not read as the input's type is returned unchanged,
 * so the input's own check reports it.
 *
 * A number is read only from decimal text, as `Schema.isStringFinite` takes
 * it: an optional sign, digits with an optional fraction (`7`, `7.5`, `.5`),
 * and an optional exponent (`1e-4`). Hexadecimal, binary or octal text
 * (`0x10`), a point with no digit after it (`5.`) and text with spaces around
 * it stay text.
 *
 * No other text is parsed as JSON, which would turn the prompt `007` into `7`.
 *
 * **Example** (Reading command-line text by the input's type)
 *
 * ```ts import.meta.vitest
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const steps = NodeSpec.InputSpec.cases.Int.make({ min: 1, control: false })
 * const batch = NodeSpec.InputSpec.cases.Combo.make({ options: [1, 2, 4], control: false })
 * const prompt = NodeSpec.InputSpec.cases.String.make({ multiline: true, dynamicPrompts: false })
 * const palette = NodeSpec.InputSpec.cases.Link.make({ types: ["COLORS"] })
 *
 * NodeSpec.fromText(steps, "30") // => 30
 * NodeSpec.fromText(steps, "many") // => "many"
 * NodeSpec.fromText(batch, "2") // => 2
 * NodeSpec.fromText(prompt, "007") // => "007"
 * NodeSpec.fromText(palette, '["#F4A261"]') // => ["#F4A261"]
 * ```
 *
 * @since 0.0.0
 * @category values
 */
export const fromText = (spec: InputSpec, text: string): unknown =>
  InputSpec.match(spec, {
    Int: () => numberFromText(text),
    Float: () => numberFromText(text),
    Boolean: () => Option.getOrElse(Record.get(booleans, text), () => text),
    Combo: ({ multiselect, options }) =>
      Array.findFirst(options, (option) => `${option}` === text).pipe(
        Option.orElse(() => (multiselect === true ? listFromText(text) : Option.none())),
        Option.getOrElse(() => text)
      ),
    String: () => text,
    Link: () => (takesValue(spec) ? Option.getOrElse(listFromText(text), () => text) : text),
    DynamicCombo: () => text,
    DynamicGroup: () => text,
    Autogrow: () => text,
    Dynamic: () => text,
    Opaque: () => text
  })
