/**
 * ComfyUI's node definitions (`GET /object_info`) in one shape.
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
import { Array, Match, Option, Predicate, Record, Result, Schema, SchemaGetter, String } from "effect"
import { NullAsMissing } from "../internal/nullAsMissing.ts"
import * as DecimalText from "./internal/decimalText.ts"

// -----------------------------------------------------------------------------
// Definitions
// -----------------------------------------------------------------------------

/**
 * One node class from `GET /object_info`, keeping ComfyUI's field names.
 * Each input spec is ComfyUI's `[type, options]` pair (or, for a choice list,
 * `[choices, options]`), passed through unchanged; `fromDefinition` reads them.
 * Nodes written against ComfyUI's V3 API send `null` for unset fields, so
 * every optional field also accepts `null`. Keys not listed here are dropped.
 *
 * @since 0.0.0
 * @category definitions
 */
export const NodeDefinition = Schema.Struct({
  name: Schema.String,
  display_name: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  category: Schema.optional(Schema.NullOr(Schema.String)),
  python_module: Schema.optional(Schema.NullOr(Schema.String)),
  output_node: Schema.optional(Schema.NullOr(Schema.Boolean)),
  input: Schema.Struct({
    required: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
    optional: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
    hidden: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)))
  }),
  input_order: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        required: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
        optional: Schema.optional(Schema.NullOr(Schema.Array(Schema.String)))
      })
    )
  ),
  output: Schema.Array(Schema.Unknown),
  output_name: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  // ComfyUI 0.46 sends `null` for an output whose node does not say (`[null]`).
  output_is_list: Schema.optional(Schema.NullOr(Schema.Array(Schema.NullOr(Schema.Boolean))))
})

/**
 * @since 0.0.0
 * @category definitions
 */
export type NodeDefinition = typeof NodeDefinition.Type

/**
 * The body of `GET /object_info`: node class to its definition.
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

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * A value in a choice list. Most are strings; a few nodes list numbers.
 *
 * @since 0.0.0
 * @category models
 */
export const Choice = Schema.Union([Schema.String, Schema.Finite])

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
 * @since 0.0.0
 * @category models
 */
export const Upload = Schema.Literals(["image", "video", "audio", "model"])

/**
 * @since 0.0.0
 * @category models
 */
export type Upload = typeof Upload.Type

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
 * One choice of a DynamicCombo input: its key, and the inputs choosing it
 * adds, as ComfyUI defines them (raw, so a choice can hold another
 * DynamicCombo). `optionInputs` reads them.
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
 * The rows of a DynamicGroup input: each row has an input for each of the
 * template's fields, as ComfyUI defines them (raw), and the group holds at
 * least `min` rows. `optionInputs` reads them.
 *
 * @since 0.0.2
 * @category models
 */
export const DynamicGroup = Schema.Struct({
  min: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  required: Schema.Record(Schema.String, Schema.Unknown),
  optional: Schema.Record(Schema.String, Schema.Unknown)
})

/**
 * @since 0.0.2
 * @category models
 */
export type DynamicGroup = typeof DynamicGroup.Type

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
 *   list of its choices.
 * - `Dynamic`: a V3 input that expands into several dotted inputs, such as
 *   `group.field`. A DynamicCombo (`COMFY_DYNAMICCOMBO_V3`) has `options`:
 *   it takes one of their keys, and the inputs of the option it holds
 *   follow it, named under it (`format.codec`, see `optionInputs`). A
 *   DynamicGroup (`COMFY_DYNAMICGROUP_V3`) has `group`: rows of the same
 *   fields follow it, named under it and the row's index
 *   (`loras.0.strength`); the editor saves how many, which it never sends.
 *   The dynamic types but a DynamicCombo take no value of their own.
 * - `Opaque`: a spec this module cannot read. It takes no value.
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
    upload: Schema.optional(Upload),
    control: Schema.Boolean,
    multiselect: Schema.optional(Schema.Boolean)
  },
  Dynamic: {
    type: Schema.String,
    options: Schema.optional(Schema.Array(DynamicOption)),
    group: Schema.optional(DynamicGroup)
  },
  Opaque: { type: Schema.String }
})

/**
 * @since 0.0.0
 * @category models
 */
export type InputSpec = typeof InputSpec.Type

/**
 * One input of a node class. `forceInput` means the editor shows it as a
 * socket, never a widget, although its type takes a value; an optional
 * input with `defaultInput` is shown the same way.
 *
 * `widgetType` names the widget the editor draws for the input when ComfyUI
 * names one: a painted mask (`PAINTER`) for a `STRING`, or the `FLOAT` widget
 * for an input that takes `FLOAT,INT`. `socketless` means the editor draws
 * the widget only, with no socket to link it.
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
  socketless: Schema.optional(Schema.Boolean),
  spec: InputSpec
})

/**
 * @since 0.0.0
 * @category models
 */
export type InputSlot = typeof InputSlot.Type

/**
 * One output of a node class. `isList` means it emits a list that ComfyUI
 * runs the next node once per item of.
 *
 * @since 0.0.0
 * @category models
 */
export const OutputSlot = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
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
 * is the class's own description, when the server gives one.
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

const RawOptions = Schema.Struct({
  default: Schema.optional(Schema.Unknown),
  min: NullAsMissing(Schema.Finite),
  max: NullAsMissing(Schema.Finite),
  step: NullAsMissing(Schema.Finite),
  control_after_generate: NullAsMissing(Schema.Union([Schema.Boolean, Schema.String])),
  forceInput: NullAsMissing(Schema.Boolean),
  defaultInput: NullAsMissing(Schema.Boolean),
  dynamicPrompts: NullAsMissing(Schema.Boolean),
  multiline: NullAsMissing(Schema.Boolean),
  options: NullAsMissing(Schema.Array(Choice)),
  image_upload: NullAsMissing(Schema.Boolean),
  video_upload: NullAsMissing(Schema.Boolean),
  animated_image_upload: NullAsMissing(Schema.Boolean),
  audio_upload: NullAsMissing(Schema.Boolean),
  file_upload: NullAsMissing(Schema.Boolean),
  tooltip: NullAsMissing(Schema.String),
  widgetType: NullAsMissing(Schema.String),
  socketless: NullAsMissing(Schema.Boolean),
  multiselect: NullAsMissing(Schema.Boolean),
  template: Schema.optional(Schema.Unknown)
})

type RawOptions = typeof RawOptions.Type

// A MatchType input's template, as the editor reads it; one it cannot read
// makes a socket of any type.
const decodeMatchTemplate = Schema.decodeUnknownOption(Schema.Struct({ allowed_types: Schema.String }))

const RawHead = Schema.Union([Schema.String, Schema.Array(Choice)])

const decodeRawInput = Schema.decodeUnknownOption(
  Schema.Union([Schema.Tuple([RawHead, RawOptions]), Schema.Tuple([RawHead])])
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
        ),
        tooltip: NullAsMissing(Schema.String)
      })
    ]),
    [Schema.Unknown]
  )
)

// `["COMFY_DYNAMICGROUP_V3", { template: { required, optional }, min }]`; the
// editor holds no rows below `min`, 0 when left out.
const decodeRawDynamicGroup = Schema.decodeUnknownOption(
  Schema.TupleWithRest(
    Schema.Tuple([
      Schema.Literal("COMFY_DYNAMICGROUP_V3"),
      Schema.Struct({
        template: Schema.Struct({ required: RawGroup, optional: RawGroup }),
        min: NullAsMissing(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
        tooltip: NullAsMissing(Schema.String)
      })
    ]),
    [Schema.Unknown]
  )
)

const decodeHeadType = Schema.decodeUnknownOption(Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Unknown]))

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
  Predicate.isNotNullish(options.control_after_generate)
    ? options.control_after_generate !== false && options.control_after_generate !== ""
    : seedName

const decodeControlMode = Schema.decodeUnknownOption(ControlMode)

// The mode an INT's control widget starts in: the one the option names, or
// `randomize` for `true`, for a seed named so, and for any other text (a
// group node's name for the widget).
const controlModeOf = (options: RawOptions): ControlMode =>
  Option.getOrElse(decodeControlMode(options.control_after_generate), () => "randomize")

// The option that marks each kind, in the order they are tried. An animated
// image uploads like any other image.
const uploadOptions: ReadonlyArray<readonly [option: keyof RawOptions, kind: Upload]> = [
  ["animated_image_upload", "image"],
  ["image_upload", "image"],
  ["video_upload", "video"],
  ["audio_upload", "audio"],
  ["file_upload", "model"]
]

const uploadOf = (options: RawOptions): Upload | undefined =>
  Option.getOrUndefined(
    Array.findFirst(uploadOptions, ([option, kind]) => (options[option] === true ? Option.some(kind) : Option.none()))
  )

// The types whose value ComfyUI checks, and the editor's widgets for them.
const valueTypes: ReadonlyArray<string> = ["INT", "FLOAT", "STRING", "BOOLEAN", "COMBO"]

const specOf = (name: string, head: typeof RawHead.Type, options: RawOptions): InputSpec => {
  const bounds = {
    min: options.min,
    max: options.max,
    step: options.step
  }
  // An input of several types, such as `FLOAT,INT`, takes the value of the
  // widget `widgetType` names. A widget of the editor's own, such as a painted
  // mask (`PAINTER`) for a `STRING`, still sends the input's type.
  const shown =
    Predicate.isString(head) && options.widgetType !== undefined && Array.contains(valueTypes, options.widgetType)
      ? options.widgetType
      : head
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

// A MultiCombo is marked by `multiselect`, which ComfyUI checks a list by.
const comboOf = (options: ReadonlyArray<Choice>, raw: RawOptions): InputSpec =>
  InputSpec.cases.Combo.make({
    options,
    default: Option.getOrUndefined(decodeChoice(raw.default)),
    upload: uploadOf(raw),
    control: hasControl(raw, false),
    ...(raw.multiselect === true ? { multiselect: true } : {})
  })

/**
 * Reads one raw input spec, such as `["INT", { "min": 1 }]`. A spec it cannot
 * read becomes `Opaque`, so one odd custom node does not hide the rest.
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
export const inputSlot = (name: string, raw: unknown, required: boolean): InputSlot =>
  Option.match(dynamicSpec(raw), {
    onSome: ({ spec, tooltip }) => ({ name, required, forceInput: false, tooltip, spec }),
    onNone: () => plainInputSlot(name, raw, required)
  })

// A DynamicCombo with its options, or a DynamicGroup with its fields.
const dynamicSpec = (raw: unknown): Option.Option<{ readonly spec: InputSpec; readonly tooltip: string | undefined }> =>
  Option.orElse(
    Option.map(decodeRawDynamicCombo(raw), ([type, { options, tooltip }]) => ({
      tooltip,
      spec: InputSpec.cases.Dynamic.make({
        type,
        options: Array.map(options, (option) => ({
          key: option.key,
          required: option.inputs?.required ?? {},
          optional: option.inputs?.optional ?? {}
        }))
      })
    })),
    () =>
      Option.map(decodeRawDynamicGroup(raw), ([type, { min, template, tooltip }]) => ({
        tooltip,
        spec: InputSpec.cases.Dynamic.make({
          type,
          group: { min: min ?? 0, required: template.required ?? {}, optional: template.optional ?? {} }
        })
      }))
  )

// The inputs of `fields`, each named under `prefix`: the required ones, then
// the optional ones.
const fieldInputs = (prefix: string, fields: DynamicOption | DynamicGroup): ReadonlyArray<InputSlot> => [
  ...Array.map(Record.toEntries(fields.required), ([name, raw]) => inputSlot(`${prefix}.${name}`, raw, true)),
  ...Array.map(Record.toEntries(fields.optional), ([name, raw]) => inputSlot(`${prefix}.${name}`, raw, false))
]

// How many rows the editor holds for a group given `count`: at least `min`,
// and `min` when the count is not a number (`dynamicGroupWidget.ts`,
// ComfyUI_frontend 1.59.6). It refuses to load more rows than it allocates:
// 256, and no more than 4096 widgets' worth, 3 a field and 1 a row
// (`dynamicGroupDiagnostics.ts`). A count past that reads as that many, so a
// corrupt one allocates no more.
const rowCount = (group: DynamicGroup, count: unknown): number => {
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
 * required inputs, then the optional ones. Any other input adds none.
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
 * Array.map(NodeSpec.optionInputs(format, "auto"), (slot) => slot.name) // => ["format.codec", "format.crf"]
 * NodeSpec.optionInputs(format, "gif") // => []
 *
 * const template = { required: { strength: ["FLOAT"] } }
 * const loras = NodeSpec.inputSlot("loras", ["COMFY_DYNAMICGROUP_V3", { template, min: 1 }], true)
 *
 * Array.map(NodeSpec.optionInputs(loras, 2), (slot) => slot.name) // => ["loras.0.strength", "loras.1.strength"]
 * Array.map(NodeSpec.optionInputs(loras, 0), (slot) => slot.name) // => ["loras.0.strength"]
 * ```
 *
 * @since 0.0.0
 * @category decoding
 */
export const optionInputs = (slot: InputSlot, value: unknown): ReadonlyArray<InputSlot> => {
  if (!InputSpec.guards.Dynamic(slot.spec)) {
    return []
  }
  const { group, options = [] } = slot.spec
  if (group !== undefined) {
    const rows = rowCount(group, value)
    // `Array.makeBy` makes at least one.
    return rows > 0 ? Array.flatten(Array.makeBy(rows, (row) => fieldInputs(`${slot.name}.${row}`, group))) : []
  }
  return Option.match(
    Array.findFirst(options, (option) => option.key === value),
    {
      onNone: () => [],
      onSome: (option) => fieldInputs(slot.name, option)
    }
  )
}

const plainInputSlot = (name: string, raw: unknown, required: boolean): InputSlot =>
  Option.match(decodeRawInput(raw), {
    onNone: () => ({
      name,
      required,
      forceInput: false,
      spec: InputSpec.cases.Opaque.make({
        type: Option.match(decodeHeadType(raw), { onNone: () => "unknown", onSome: ([type]) => type })
      })
    }),
    onSome: ([head, options = {}]) => ({
      name,
      required,
      forceInput: options.forceInput === true || (!required && options.defaultInput === true),
      tooltip: options.tooltip,
      ...(options.widgetType === undefined ? {} : { widgetType: options.widgetType }),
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

/**
 * Reads one node class from `GET /object_info`.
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
  return {
    classType,
    displayName: definition.display_name ?? definition.name,
    description: definition.description ?? undefined,
    module: definition.python_module ?? "nodes",
    outputNode: definition.output_node === true,
    inputs: Array.appendAll(
      Array.map(ordered(required, definition.input_order?.required), (name) => inputSlot(name, required[name], true)),
      Array.map(ordered(optional, definition.input_order?.optional), (name) => inputSlot(name, optional[name], false))
    ),
    hidden: Record.keys(definition.input.hidden ?? {}),
    outputs: Array.map(definition.output, (raw, index) => {
      const declared = Predicate.isString(raw) ? raw : "COMBO"
      return {
        name: Option.getOrElse(Array.get(definition.output_name ?? [], index), () => declared),
        // A MatchType output gives what is linked to its inputs; the editor
        // draws it as `*`, which links to any input.
        type: declared === matchType ? "*" : declared,
        isList: Option.contains(Array.get(definition.output_is_list ?? [], index), true)
      }
    })
  }
}

/**
 * Reads every node class in a `GET /object_info` answer.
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

// Any whole number, as ComfyUI's `int()` takes it. `Schema.Int` stops at
// 2^53, and a seed goes up to 2^64 - 1: the editor sends one past 2^53 as the
// nearest number JavaScript holds.
const Integer = Schema.Finite.check(
  Schema.makeFilter((n: number) => globalThis.Number.isInteger(n), {
    expected: "an integer",
    toJsonSchema: () => ({ type: "integer" }),
    arbitraryConstraint: { number: "integer" }
  })
)

const bounded = (
  schema: Schema.Codec<number>,
  spec: { readonly min?: number | undefined; readonly max?: number | undefined }
): Schema.Codec<number> => {
  const min = Predicate.isUndefined(spec.min) ? schema : schema.check(Schema.isGreaterThanOrEqualTo(spec.min))
  return Predicate.isUndefined(spec.max) ? min : min.check(Schema.isLessThanOrEqualTo(spec.max))
}

// A MultiCombo's value: one choice, or a list of them, which a prompt holds as
// `{ "__value__": [...] }`, as the editor sends it: a bare list reads as a link.
const someChoices = (options: ReadonlyArray<Choice>): Schema.Codec<unknown, unknown> => {
  const choice = Schema.Literals(options)
  const sent = Schema.Struct({ __value__: Schema.Array(choice) })
  return Schema.Union([
    choice,
    sent,
    Schema.Array(choice).pipe(
      Schema.decodeTo(sent, {
        decode: SchemaGetter.transform((list) => ({ __value__: list })),
        encode: SchemaGetter.transform(({ __value__: list }) => list)
      })
    )
  ])
}

/**
 * The schema a value for this input must pass, the same checks ComfyUI makes
 * when it validates a prompt: an integer or a finite number within `min` and
 * `max`, a string, a boolean, or one of a choice list (a DynamicCombo's
 * option keys too). `None` when the input takes no value (a link, another
 * dynamic input or an unreadable input).
 *
 * A `multiselect` choice list also takes a list of its choices, and decoding
 * one gives it as a prompt holds it, `{ "__value__": [...] }`, which it takes
 * too.
 *
 * An integer can be past 2^53, as ComfyUI's seeds go to 2^64 - 1. JavaScript
 * holds such a number only to the nearest one it can, as in the editor: the
 * largest seed reads as 2^64, which this check takes, as its `max` reads the
 * same, and ComfyUI refuses as past it.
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
    Combo: (combo) =>
      Option.some(combo.multiselect === true ? someChoices(combo.options) : Schema.Literals(combo.options)),
    Link: () => Option.none(),
    Dynamic: ({ options }) =>
      Option.map(Option.fromUndefinedOr(options), (all) => Schema.Literals(Array.map(all, (option) => option.key))),
    Opaque: () => Option.none()
  })

/**
 * Whether the input takes a value, so the editor saves it as a widget. A
 * template can set each of these but a DynamicCombo, whose option it cannot
 * switch yet. A DynamicGroup takes none: the editor saves how many rows it
 * holds, and sends the rows' fields.
 *
 * **Example** (Telling a widget from a socket)
 *
 * ```ts import.meta.vitest
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * NodeSpec.takesValue(NodeSpec.InputSpec.cases.Int.make({ default: 20, control: false })) // => true
 * NodeSpec.takesValue(NodeSpec.InputSpec.cases.Link.make({ types: ["MODEL"] })) // => false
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
    Link: () => false,
    Dynamic: ({ options }) => options !== undefined,
    Opaque: () => false
  })

const numberFromText = (text: string): unknown => Result.getOrElse(DecimalText.decode(text), () => text)

const booleans: Readonly<Record<string, boolean>> = { true: true, false: false }

/**
 * Reads a value typed as text (a command-line flag) the way the input takes
 * it: a number for `Int` and `Float`, `true` or `false` for `Boolean`, the
 * matching choice for `Combo` (whose choices can be numbers), and the text
 * itself otherwise. Text that does not read as the input's type is returned
 * unchanged, so the input's own check reports it.
 *
 * A number is read only from decimal text, as `Schema.isStringFinite` takes
 * it: an optional sign, digits with an optional fraction (`7`, `7.5`, `.5`),
 * and an optional exponent (`1e-4`). Hexadecimal, binary or octal text
 * (`0x10`), a point with no digit after it (`5.`) and text with spaces around
 * it stay text.
 *
 * Text is never parsed as JSON, which would turn the prompt `007` into `7`.
 *
 * **Example** (Reading command-line text by the input's type)
 *
 * ```ts import.meta.vitest
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const steps = NodeSpec.InputSpec.cases.Int.make({ min: 1, control: false })
 * const batch = NodeSpec.InputSpec.cases.Combo.make({ options: [1, 2, 4], control: false })
 * const prompt = NodeSpec.InputSpec.cases.String.make({ multiline: true, dynamicPrompts: false })
 *
 * NodeSpec.fromText(steps, "30") // => 30
 * NodeSpec.fromText(steps, "many") // => "many"
 * NodeSpec.fromText(batch, "2") // => 2
 * NodeSpec.fromText(prompt, "007") // => "007"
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
    Combo: (combo) =>
      Option.getOrElse(
        Array.findFirst(combo.options, (option) => `${option}` === text),
        () => text
      ),
    String: () => text,
    Link: () => text,
    Dynamic: () => text,
    Opaque: () => text
  })
