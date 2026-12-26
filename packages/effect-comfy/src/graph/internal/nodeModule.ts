/**
 * What `NodeCodegen` writes for each class, which `GraphCodegen` reads back
 * so the code it writes compiles against that module: the name each class is
 * exported under, the names its handle gives its outputs, the default each
 * input sends and whether `Graph` lets it be left out. Both read them
 * here, so the two cannot disagree.
 */
import { Array, Codegen, Option, Order, Predicate, Record, Result, Schema, String } from "effect"
import * as EditorInputs from "../../internal/editorInputs.ts"
import * as FileList from "../../internal/fileList.ts"
import { escapeInvisible, hasInvisible, invisible } from "../../internal/invisible.ts"
import {
  type Choice,
  InputSpec,
  inputSlot,
  type InputSlot,
  type NodeSpec,
  socketType
} from "../../workflow/NodeSpec.ts"

// -----------------------------------------------------------------------------
// Source text
// -----------------------------------------------------------------------------

// Codegen.literal writes a string as JSON does, with invisible characters raw.
// Their escapes keep its value, and keep it JSON, which `recordedHashes` reads
// a quoted key as: a tag character is two `\u` escapes, not one `\u{...}`,
// which JSON does not read.
export const literal = (value: string | number | boolean): string => escapeInvisible(Codegen.literal(value))

// A whole number past 2^53 is written as the exact value it holds. The
// shortest text that reads back as it, which is what `literal` writes, has
// digits it does not hold: the `max` of ComfyUI's largest seed, which
// `NodeSpec` reads as 2^64 - 2048, is 18446744073709549568, which `literal`
// writes as 18446744073709550000.
export const valueLiteral = (value: string | number | boolean): string =>
  Predicate.isNumber(value) && Number.isInteger(value) && !Number.isSafeInteger(value)
    ? BigInt(value).toString()
    : literal(value)

// Codegen.propertyKey writes a name with an invisible character in it bare when
// it is an identifier, and raw between quotes when it is not.
export const propertyKey = (name: string): string => (hasInvisible(name) ? literal(name) : Codegen.propertyKey(name))

/** JSON as the code that makes it, on one line. */
export const jsonLiteral = (value: Schema.Json): string => {
  if (value === null) {
    return "null"
  }
  if (Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value)) {
    return valueLiteral(value)
  }
  if (Predicate.isIterable(value)) {
    return `[${Array.join(
      Array.map(value, (item) => jsonLiteral(item)),
      ", "
    )}]`
  }
  const fields = Array.map(Record.toEntries(value), ([key, item]) => `${propertyKey(key)}: ${jsonLiteral(item)}`)
  return Array.isReadonlyArrayNonEmpty(fields) ? `{ ${Array.join(fields, ", ")} }` : "{}"
}

/** Whether `name` can follow a `.`: an identifier, reserved or not, with no invisible character in it. */
export const isPropertyName = (name: string): boolean => !hasInvisible(name) && Codegen.propertyKey(name) === name

/** `object.name`, or `object["name"]` when `name` cannot follow a `.`. */
export const member = (name: string): string => (isPropertyName(name) ? `.${name}` : `[${literal(name)}]`)

// The whitespace that lint's core no-irregular-whitespace reports in a comment,
// other than the invisible characters: the line and paragraph separators, and
// spaces other than U+0020. A carriage return ends a line too, so what follows
// one in a `//` comment would be code.
const lineSeparator = /\r\n?|[\u2028\u2029]/gu
const otherSpace = /[\f\v\u0085\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/gu

/**
 * Text from a server or a workflow, made fit for a comment. A lone surrogate,
 * which Python's strings allow and UTF-8 cannot hold, becomes U+FFFD. A
 * comment reads no escapes, so an invisible character is written as its
 * escape's text, `\u200B`; a line separator ends the line, and another space
 * is written as a plain one.
 */
export const commentText = (text: string): string =>
  String.replaceAll(String.replaceAll(escapeInvisible(String.toWellFormed(text)), lineSeparator, "\n"), otherSpace, " ")

// -----------------------------------------------------------------------------
// Export names
// -----------------------------------------------------------------------------

/** The declaration a node module ends with, which no class can be exported as. */
export const metadataName = "generatedFrom"

// Whether the module declares a class under its own name: an identifier that
// Codegen does not reserve (`delete` is a keyword) and that is not the
// metadata's. Codegen answers, in a module of its own, so the grammar and the
// reserved words stay Effect's. A name with an invisible character in it (a
// joiner, a Hangul filler, a variation selector) is an identifier to
// JavaScript, but is not written bare here.
const keepsName = (name: string): boolean =>
  !hasInvisible(name) && new Codegen.Module([metadataName]).declare(name).name === name

/**
 * The name Module.declare is asked for: it keeps an invisible character that
 * may stand in an identifier, so each becomes `_`, as other characters do.
 */
export const declaredName = (name: string): string => String.replaceAll(name, invisible, "_")

// A module can export any string name except one with a lone surrogate, which
// Python's strings allow and JavaScript's export names do not.
const isExportName = (name: string): boolean => String.isWellFormed(name)

const byName = Order.mapInput(Order.String, (spec: NodeSpec) => spec.classType)

/** A class of a node module, and the binding it is declared as. */
export interface Declared {
  readonly spec: NodeSpec
  readonly binding: Codegen.DeclarationBinding
}

/**
 * A node module's declarations: its metadata, then each class, given its
 * export name (made an identifier, with a number added when it is taken or
 * reserved). The classes that keep their names are declared first, each by
 * name, so a name made up for another class (`delete1` for `delete`) is never
 * one a class really has, which the module would export twice.
 */
export const declareClasses = (
  specs: Readonly<Record<string, NodeSpec>>
): {
  readonly module: Codegen.Module
  readonly metadata: Codegen.DeclarationBinding
  readonly classes: ReadonlyArray<Declared>
} => {
  const module = new Codegen.Module()
  const metadata = module.declare(metadataName, { exact: true })
  const [keeping, renaming] = Array.partition(Array.sort(Record.values(specs), byName), (spec) =>
    keepsName(spec.classType) ? Result.succeed(spec) : Result.fail(spec)
  )
  const classes = Array.map([...keeping, ...renaming], (spec) => ({
    spec,
    binding: module.declare(declaredName(spec.classType))
  }))
  return { module, metadata, classes }
}

/**
 * Whether a module also exports a class under its real name, as a string
 * export (`Nodes["Image Save|pysssss"]`): when its binding has another name,
 * unless that name is the metadata's or is no export name at all.
 */
export const exportsRealName = ({ binding, spec }: Declared): boolean =>
  binding.name !== spec.classType && spec.classType !== metadataName && isExportName(spec.classType)

// -----------------------------------------------------------------------------
// Outputs
// -----------------------------------------------------------------------------

const outputName = (output: NodeSpec["outputs"][number]) => (String.isNonEmpty(output.name) ? output.name : output.type)

// `name` with `_<slot>` added until it is not taken.
const freeName = (name: string, slot: number, taken: (name: string) => boolean): string =>
  taken(name) ? freeName(`${name}_${slot}`, slot, taken) : name

/**
 * Output names, all different, since `build` hands each output back under its
 * name: the first output with a name keeps it, and a later one gets its slot
 * added (`IMAGE_1`), more than once when another output is called that.
 */
export const outputNames = (spec: NodeSpec): ReadonlyArray<string> => {
  const own = Array.map(spec.outputs, (output) => outputName(output))
  return Array.reduce(own, Array.empty<string>(), (given, name, slot) => [
    ...given,
    Array.contains(Array.take(own, slot), name)
      ? freeName(
          `${name}_${slot}`,
          slot,
          (candidate) => Array.contains(own, candidate) || Array.contains(given, candidate)
        )
      : name
  ])
}

// -----------------------------------------------------------------------------
// Inputs
// -----------------------------------------------------------------------------

// A widget that holds no value of its own starts at what the editor sends for it.
const withFixedValue = (slot: InputSlot): InputSlot => {
  const { spec } = slot
  return InputSpec.guards.Link(spec) && spec.default === undefined
    ? Option.match(Record.get<string, unknown>(EditorInputs.fixedValues, socketType(slot)), {
        onNone: () => slot,
        onSome: (value) => ({ ...slot, spec: { ...spec, default: value } })
      })
    : slot
}

/**
 * A node's inputs as the module writes them: each once. An input in both the
 * required and the optional group is written as the required one, which
 * comes first and is the one ComfyUI reads: an object literal with a key
 * twice does not compile. One that the editor makes a value for as it queues
 * (`Load3D`'s picture) has none to start at.
 */
export const nodeSlots = (spec: NodeSpec): ReadonlyArray<InputSlot> =>
  Array.map(
    Array.dedupeWith(spec.inputs, (slot, other) => slot.name === other.name),
    (slot) => (EditorInputs.givenByEditor(spec.classType, slot.name) ? slot : withFixedValue(slot))
  )

/**
 * An option's or a row's inputs, the required ones then the optional ones,
 * each once, as a node's are written.
 */
export const fieldSlots = (fields: {
  readonly required: Readonly<Record<string, unknown>>
  readonly optional: Readonly<Record<string, unknown>>
}): ReadonlyArray<InputSlot> =>
  Array.dedupeWith(
    [
      ...Array.map(Record.toEntries(fields.required), ([name, raw]) => inputSlot(name, raw, true)),
      ...Array.map(Record.toEntries(fields.optional), ([name, raw]) => inputSlot(name, raw, false))
    ],
    (slot, other) => slot.name === other.name
  )

/** The input an Autogrow copies, as the module writes it. */
export const templateSlot = (spec: Extract<InputSpec, { readonly _tag: "Autogrow" }>): InputSlot =>
  inputSlot("template", spec.template, spec.required)

/** A choice input, read from its spec. */
export type ComboSpec = Extract<InputSpec, { readonly _tag: "Combo" }>

/** Whether a choice list holds the server's files, and is written as any string (`Graph.file`). */
export const isFileList = (combo: ComboSpec): boolean => FileList.filesOf(combo) !== undefined

/**
 * Whether an input of a type that is no value type takes a value too, and is
 * written as `Graph.widget`: the editor draws a widget for it, or the class
 * has a default for it, as one has whose own editor script draws the widget.
 * One shown as a socket only takes links.
 */
export const isWidget = (slot: InputSlot): boolean =>
  InputSpec.guards.Link(slot.spec) &&
  !slot.forceInput &&
  (Predicate.isNotNullish(slot.spec.default) || EditorInputs.drawsWidget(socketType(slot), slot))

const isJson = Schema.is(Schema.Json)

// The choice the editor starts a combo at: its default, unless that is empty
// (`""` or `0`), which the editor skips for the first choice. A default that is
// not one of the choices is none: the server refuses a value not in the list,
// and `Graph.combo` would not compile with it, so `build` asks for a choice.
const startingChoice = (combo: ComboSpec): Choice | undefined => {
  const start = Predicate.isTruthy(combo.default) ? combo.default : combo.options[0]
  return start !== undefined && Array.contains(combo.options, start) ? start : undefined
}

/**
 * The value `build` sends for an input left out: its default, as the module
 * writes it, or none. A value input shown as a socket has no widget, so the
 * editor sends no default, and neither does the module. A server file, a list
 * of choices (which the editor starts empty), an input that takes links only,
 * an unreadable one and a dynamic one have none either, and a copy of an
 * Autogrow gets none.
 */
export const sentDefault = (slot: InputSlot): Schema.Json | undefined =>
  slot.forceInput
    ? undefined
    : InputSpec.match(slot.spec, {
        Int: (int) => int.default,
        Float: (float) => float.default,
        String: (text) => text.default,
        Boolean: (flag) => flag.default,
        Combo: (combo) => (isFileList(combo) || combo.multiselect === true ? undefined : startingChoice(combo)),
        Link: ({ default: value }) => (value !== null && isWidget(slot) && isJson(value) ? value : undefined),
        DynamicCombo: () => undefined,
        DynamicGroup: () => undefined,
        Autogrow: () => undefined,
        Dynamic: () => undefined,
        Opaque: () => undefined
      })

/**
 * Inputs that `Graph.optional` does not describe: a dynamic input `build`
 * cannot check (`Graph.dynamic`), which can already be left out, and an
 * Autogrow and a DynamicGroup, which ComfyUI asks for the copies or rows
 * their `min` says whether the input itself is optional or not.
 */
export const ownRequirement = InputSpec.isAnyOf(["Dynamic", "Autogrow", "DynamicGroup"])

// The `required` of the `Graph` input the module writes for a slot:
// `Graph.dynamic` makes `false`, `Graph.autogrow` and `Graph.dynamicGroup`
// make `true`, and any other input is wrapped in `Graph.optional` unless the
// slot is required.
const requiredField = (slot: InputSlot): boolean =>
  ownRequirement(slot.spec) ? !InputSpec.guards.Dynamic(slot.spec) : slot.required

/**
 * Whether `Graph` lets the input be left out, as the types the module
 * writes say: an optional input, one with a default, an Autogrow whose copies
 * are optional or start from 0, a DynamicGroup from 0 rows, and a dynamic
 * input it cannot check, which takes only dotted names.
 */
export const isOmittable = (slot: InputSlot): boolean =>
  InputSpec.match(slot.spec, {
    Autogrow: (grow) => !requiredField(templateSlot(grow)) || grow.min === 0,
    DynamicGroup: (group) => group.min === 0,
    Dynamic: () => true,
    Link: () => !slot.required || sentDefault(slot) !== undefined,
    Int: () => !slot.required || sentDefault(slot) !== undefined,
    Float: () => !slot.required || sentDefault(slot) !== undefined,
    String: () => !slot.required || sentDefault(slot) !== undefined,
    Boolean: () => !slot.required || sentDefault(slot) !== undefined,
    Combo: () => !slot.required || sentDefault(slot) !== undefined,
    DynamicCombo: () => !slot.required,
    Opaque: () => !slot.required
  })
