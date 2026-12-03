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
import { Array, Match, Option, Predicate, Record, Result, Schema, String } from "effect"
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
 * `image_upload`, `video_upload` and `audio_upload` options.
 *
 * @since 0.0.0
 * @category models
 */
export const Upload = Schema.Literals(["image", "video", "audio"])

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
 * @since 0.0.0
 * @category models
 */
export const ControlMode = Schema.Literals(["fixed", "increment", "decrement", "randomize"])

/**
 * @since 0.0.0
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
 *   and drops comments.
 * - `Dynamic`: a V3 input that expands into several dotted inputs, such as
 *   `group.field`. A DynamicCombo (`COMFY_DYNAMICCOMBO_V3`) has `options`:
 *   it takes one of their keys, and the inputs of the option it holds
 *   follow it, named under it (`format.codec`, see `optionInputs`). The
 *   other dynamic types take no value of their own.
 * - `Opaque`: a spec this module cannot read. It takes no value.
 *
 * Input types that are not one of the value types are links: ComfyUI cannot
 * tell a custom widget type from a custom link type, and neither can we.
 * `EditorWorkflow` reads such a widget's value from what a node saved.
 *
 * @since 0.0.0
 * @category models
 */
export const InputSpec = Schema.TaggedUnion({
  Link: { types: Schema.Array(Schema.String) },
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
    control: Schema.Boolean
  },
  Dynamic: { type: Schema.String, options: Schema.optional(Schema.Array(DynamicOption)) },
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
 * @since 0.0.0
 * @category models
 */
export const InputSlot = Schema.Struct({
  name: Schema.String,
  required: Schema.Boolean,
  forceInput: Schema.Boolean,
  tooltip: Schema.optional(Schema.String),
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
  tooltip: NullAsMissing(Schema.String),
  widgetType: NullAsMissing(Schema.String)
})

type RawOptions = typeof RawOptions.Type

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

const decodeHeadType = Schema.decodeUnknownOption(Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Unknown]))

const decodeFinite = Schema.decodeUnknownOption(Schema.Finite)
const decodeString = Schema.decodeUnknownOption(Schema.String)
const decodeBoolean = Schema.decodeUnknownOption(Schema.Boolean)
const decodeChoice = Schema.decodeUnknownOption(Choice)

// ComfyUI's dynamic V3 input types. `COMFY_MATCHTYPE_V3` is not one: it is a
// link whose type follows another input's.
const dynamicTypes: ReadonlyArray<string> = [
  "COMFY_AUTOGROW_V3",
  "COMFY_DYNAMICCOMBO_V3",
  "COMFY_DYNAMICSLOT_V3",
  "COMFY_DYNAMICGROUP_V3"
]

// The editor adds a "control after generate" widget when the option is set
// to anything but `false`, and to an INT named `seed` or `noise_seed` unless
// the option says `false`.
const hasControl = (options: RawOptions, seedName: boolean): boolean =>
  Predicate.isNotNullish(options.control_after_generate) ? options.control_after_generate !== false : seedName

const decodeControlMode = Schema.decodeUnknownOption(ControlMode)

// The mode an INT's control widget starts in: the one the option names, or
// `randomize` for `true`, for a seed named so, and for any other text (a
// group node's name for the widget).
const controlModeOf = (options: RawOptions): ControlMode =>
  Option.getOrElse(decodeControlMode(options.control_after_generate), () => "randomize")

// An animated image uploads like any other image.
const uploadOf = (options: RawOptions): Upload | undefined =>
  options.animated_image_upload === true
    ? "image"
    : Option.getOrUndefined(Array.findFirst(Upload.literals, (kind) => options[`${kind}_upload`] === true))

const specOf = (name: string, head: typeof RawHead.Type, options: RawOptions): InputSpec => {
  const bounds = {
    min: options.min,
    max: options.max,
    step: options.step
  }
  // An input of several types, such as `FLOAT,INT`, is shown as the widget
  // `widgetType` names.
  const shown = Predicate.isString(head) && options.widgetType !== undefined ? options.widgetType : head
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
    // Any other type: a socket for a link, of one type or several.
    Match.when(Match.string, (type) =>
      Array.contains(dynamicTypes, type)
        ? InputSpec.cases.Dynamic.make({ type })
        : InputSpec.cases.Link.make({ types: Array.map(String.split(type, ","), (part) => String.trim(part)) })
    ),
    // A list of choices, the older way to declare a combo.
    Match.orElse((choices) => comboOf(choices, options))
  )
}

const comboOf = (options: ReadonlyArray<Choice>, raw: RawOptions): InputSpec =>
  InputSpec.cases.Combo.make({
    options,
    default: Option.getOrUndefined(decodeChoice(raw.default)),
    upload: uploadOf(raw),
    control: hasControl(raw, false)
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
  Option.match(decodeRawDynamicCombo(raw), {
    onSome: ([type, { options, tooltip }]) => ({
      name,
      required,
      forceInput: false,
      tooltip,
      spec: InputSpec.cases.Dynamic.make({
        type,
        options: Array.map(options, (option) => ({
          key: option.key,
          required: option.inputs?.required ?? {},
          optional: option.inputs?.optional ?? {}
        }))
      })
    }),
    onNone: () => plainInputSlot(name, raw, required)
  })

/**
 * The inputs a DynamicCombo adds when it holds `key`, each named under it
 * (`format` holding `auto` adds `format.codec`): the option's required
 * inputs, then its optional ones. Any other input, or a key that is not one
 * of its options, adds none.
 *
 * **Example** (Naming the inputs an option adds)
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
 * ```
 *
 * @since 0.0.0
 * @category decoding
 */
export const optionInputs = (slot: InputSlot, key: unknown): ReadonlyArray<InputSlot> =>
  InputSpec.guards.Dynamic(slot.spec)
    ? Option.match(
        Array.findFirst(slot.spec.options ?? [], (option) => option.key === key),
        {
          onNone: () => [],
          onSome: (option) => [
            ...Array.map(Record.toEntries(option.required), ([name, raw]) =>
              inputSlot(`${slot.name}.${name}`, raw, true)
            ),
            ...Array.map(Record.toEntries(option.optional), ([name, raw]) =>
              inputSlot(`${slot.name}.${name}`, raw, false)
            )
          ]
        }
      )
    : []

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
      const type = Predicate.isString(raw) ? raw : "COMBO"
      return {
        name: definition.output_name?.[index] ?? type,
        type,
        isList: definition.output_is_list?.[index] ?? false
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

const bounded = (
  schema: Schema.Codec<number>,
  spec: { readonly min?: number | undefined; readonly max?: number | undefined }
): Schema.Codec<number> => {
  const min = Predicate.isUndefined(spec.min) ? schema : schema.check(Schema.isGreaterThanOrEqualTo(spec.min))
  return Predicate.isUndefined(spec.max) ? min : min.check(Schema.isLessThanOrEqualTo(spec.max))
}

/**
 * The schema a value for this input must pass, the same checks ComfyUI makes
 * when it validates a prompt: an integer or a finite number within `min` and
 * `max`, a string, a boolean, or one of a choice list (a DynamicCombo's
 * option keys too). `None` when the input takes no value (a link, another
 * dynamic input or an unreadable input).
 *
 * The integer check also rejects integers beyond 2^53, which JavaScript
 * cannot hold exactly.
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
    Int: (int) => Option.some(bounded(Schema.Int, int)),
    Float: (float) => Option.some(bounded(Schema.Finite, float)),
    String: () => Option.some(Schema.String),
    Boolean: () => Option.some(Schema.Boolean),
    Combo: (combo) => Option.some(Schema.Literals(combo.options)),
    Link: () => Option.none(),
    Dynamic: ({ options }) =>
      Option.map(Option.fromUndefinedOr(options), (all) => Schema.Literals(Array.map(all, (option) => option.key))),
    Opaque: () => Option.none()
  })

/**
 * Whether the input takes a value, so the editor saves it as a widget. A
 * template can set each of these but a DynamicCombo, whose option it cannot
 * switch yet.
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
export const takesValue = (spec: InputSpec): boolean => Option.isSome(valueSchema(spec))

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
