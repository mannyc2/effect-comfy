/**
 * Writes a server's node classes as a TypeScript module of `Graph` nodes,
 * which `comfy codegen` saves for `Graph.build` to use.
 *
 * The module is plain data, one `Graph.node` per class, built with Effect's
 * `Codegen.Module`. Each class is exported under its name, made an identifier
 * when it is not one or is taken (and then also exported under its real name,
 * so `Nodes["Image Save|pysssss"]` works). It ends with
 * `generatedFrom`: the ComfyUI version, and a short hash per class of what
 * was written for it. `drift` compares those hashes with a server's, which
 * is how `comfy codegen --check` tells when the file is out of date. Server
 * files (model and image lists) are never written, so adding a model changes
 * nothing.
 *
 * Choice lists that list server files are typed as any string (`Graph.file`):
 * a list with an upload option, an empty list, or one whose choices look like
 * file names, with an extension (`SD1.5/model.safetensors`). A list of folders
 * cannot be told from a fixed list, and is typed by its choices. A class's
 * description and an input's tooltip become doc comments, so an editor shows
 * them on hover; they come from the server the module is generated from. A
 * character of the server's that takes no room on screen (a zero-width or
 * direction-changing character, a filler) is never written raw: a string
 * holds its escape, a doc comment the escape's text, and a name that holds
 * one is quoted or made an identifier without it.
 *
 * Everything here is pure: `generate` builds its `Codegen.Module` and
 * prints it in one call.
 *
 * @since 0.0.0
 */
import { Array, Codegen, Option, Order, pipe, Predicate, Record, Result, Schema, String, Tuple } from "effect"
import { escapeInvisible, hasInvisible, invisible } from "../internal/invisible.ts"
import {
  AutogrowNames,
  type Choice,
  InputSpec,
  inputSlot,
  type InputSlot,
  type NodeSpec
} from "../workflow/NodeSpec.ts"

// -----------------------------------------------------------------------------
// Writing
// -----------------------------------------------------------------------------

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  /** Where the module imports `Graph` from. Defaults to `effect-comfy/graph`. */
  readonly importFrom?: string | undefined
  /** The ComfyUI version the definitions came from, from `GET /system_stats`. */
  readonly comfyui?: string | undefined
}

/**
 * A generated module, and the hash it records per class.
 *
 * @since 0.0.0
 * @category models
 */
export interface Generated {
  readonly source: string
  readonly hashes: Readonly<Record<string, string>>
}

const metadataName = "generatedFrom"

// Whether the module declares a class under its own name: an identifier that
// Codegen does not reserve (`delete` is a keyword) and that is not the
// metadata's. Codegen answers, in a module of its own, so the grammar and the
// reserved words stay Effect's. A name with an invisible character in it (a
// joiner, a Hangul filler, a variation selector) is an identifier to
// JavaScript, but is not written bare here.
const keepsName = (name: string): boolean =>
  !hasInvisible(name) && new Codegen.Module([metadataName]).declare(name).name === name

// The name Module.declare is asked for: it keeps an invisible character that
// may stand in an identifier, so each becomes `_`, as other characters do.
const declaredName = (name: string): string => String.replaceAll(name, invisible, "_")

// A module can export any string name except one with a lone surrogate, which
// Python's strings allow and JavaScript's export names do not.
const isExportName = (name: string): boolean => String.isWellFormed(name)

const { code, docComment, indent, join } = Codegen

// Codegen.literal writes a string as JSON does, with invisible characters raw.
// Their escapes keep its value, and keep it JSON, which `recordedHashes` reads
// a quoted key as: a tag character is two `\u` escapes, not one `\u{...}`,
// which JSON does not read.
const literal = (value: string | number | boolean): string => escapeInvisible(Codegen.literal(value))

// Codegen.propertyKey writes a name with an invisible character in it bare when
// it is an identifier, and raw between quotes when it is not.
const propertyKey = (name: string): string => (hasInvisible(name) ? literal(name) : Codegen.propertyKey(name))

type Fragment = Codegen.Fragment

// `open` and `close` around the items, one per line, leaving out `undefined` ones.
const lines = (open: string, close: string, items: ReadonlyArray<Fragment | undefined>): Fragment => {
  const present = Array.filter(items, (item) => Predicate.isNotUndefined(item))
  return Array.isReadonlyArrayNonEmpty(present)
    ? code`${open}\n  ${join(
        Array.map(present, (item) => indent(item)),
        ",\n  "
      )}\n${close}`
    : code`${open}${close}`
}

// `{ ... }` with one item per line, leaving out `undefined` ones, or `{}`.
const block = (items: ReadonlyArray<Fragment | undefined>): Fragment => lines("{", "}", items)

const property = (name: string, value: Fragment): Fragment => code`${propertyKey(name)}: ${value}`

// The whitespace that lint's core no-irregular-whitespace reports in a comment,
// other than the invisible characters: the line and paragraph separators, and
// spaces other than U+0020.
const lineSeparator = /[\u2028\u2029]/gu
const otherSpace = /[\f\v\u0085\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/gu

// The server's text as a doc comment above `fragment`, or nothing when there is
// none. `docComment` escapes `*/`, so no text can end the comment early. A lone
// surrogate, which Python's strings allow and UTF-8 cannot hold, becomes U+FFFD.
// A comment reads no escapes, so an invisible character is written as its
// escape's text, `\u200B`; a line separator ends the line, and another space is
// written as a plain one.
const documented = (text: string | undefined, fragment: Fragment): Fragment =>
  code`${docComment(
    pipe(
      text ?? "",
      String.toWellFormed,
      escapeInvisible,
      String.replaceAll(lineSeparator, "\n"),
      String.replaceAll(otherSpace, " ")
    )
  )}${fragment}`

// A file name ends in an extension of two or more characters that starts
// with a letter (`.pt`, `.safetensors`, `.png`), in a folder or not; sampler
// and scheduler names do not, nor do versions (`v1.5`, `SD1.x`, `2.0`). A
// slash alone says nothing: ComfyUI's own fixed lists hold choices such as
// `hed/pidi/scribble/ted` and `pro mode / 5s duration / kling-v2-5-turbo`.
const looksLikeFile = (choice: string | number): boolean =>
  Predicate.isString(choice) && /\.[A-Za-z][A-Za-z0-9]{1,11}$/.test(choice)

type ComboSpec = Extract<InputSpec, { readonly _tag: "Combo" }>

const isFileList = (combo: ComboSpec): boolean =>
  combo.upload !== undefined ||
  !Array.isReadonlyArrayNonEmpty(combo.options) ||
  Array.some(combo.options, (choice) => looksLikeFile(choice))

// The choice the editor starts a combo at: its default, unless that is empty
// (`""` or `0`), which the editor skips for the first choice. A default that is
// not one of the choices is none: the server refuses a value not in the list,
// and `Graph.combo` would not compile with it, so `build` asks for a choice.
const startingChoice = (combo: ComboSpec): Choice | undefined => {
  const start = Predicate.isTruthy(combo.default) ? combo.default : combo.options[0]
  return start !== undefined && Array.contains(combo.options, start) ? start : undefined
}

// A whole number past 2^53 is written as the exact value it holds. The
// shortest text that reads back as it, which is what `literal` writes, has
// digits it does not hold: the `max` of ComfyUI's largest seed, which
// `NodeSpec` reads as 2^64 - 2048, is 18446744073709549568, which `literal`
// writes as 18446744073709550000.
const valueLiteral = (value: string | number | boolean): string =>
  Predicate.isNumber(value) && Number.isInteger(value) && !Number.isSafeInteger(value)
    ? BigInt(value).toString()
    : literal(value)

type Field = readonly [name: string, value: string | number | boolean | undefined]

const isSet = (field: Field): field is readonly [string, string | number | boolean] => field[1] !== undefined

// `{ default: 20, min: 1 }` with the fields that are set, as the only argument, or none.
const optionsArgument = (fields: ReadonlyArray<Field>): ReadonlyArray<string> => {
  const set = Array.filter(fields, (field) => isSet(field))
  return Array.isReadonlyArrayNonEmpty(set)
    ? [
        `{ ${Array.join(
          Array.map(set, ([key, value]) => `${key}: ${valueLiteral(value)}`),
          ", "
        )} }`
      ]
    : []
}

type NumberSpec = Extract<InputSpec, { readonly _tag: "Int" | "Float" }>

// The module's `Graph` import, bound to whatever name the module gives it.
type GraphImport = Codegen.Binding

const call = (graph: GraphImport, name: string, args: ReadonlyArray<Fragment>): Fragment =>
  code`${graph}.${name}(${join(args, ", ")})`

const numberCall = (graph: GraphImport, name: string, slot: InputSlot, spec: NumberSpec): Fragment =>
  call(
    graph,
    name,
    optionsArgument([
      // A value input shown as a socket has no widget, so the editor sends no default.
      ["default", slot.forceInput ? undefined : spec.default],
      ["min", spec.min],
      ["max", spec.max],
      ["control", spec.control || undefined]
    ])
  )

// Inputs that `Graph.optional` does not describe: a dynamic input `build`
// cannot check (`Graph.dynamic`), which can already be left out, and an
// Autogrow and a DynamicGroup, which ComfyUI asks for the copies or rows
// their `min` says whether the input itself is optional or not.
const ownRequirement = InputSpec.isAnyOf(["Dynamic", "Autogrow", "DynamicGroup"])

// An option's or a row's inputs, the required ones then the optional ones,
// each once, as a node's are written.
const fieldSlots = (fields: {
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

// Inputs as an object of `Graph` constructor calls, each with its tooltip.
const inputsCode = (graph: GraphImport, slots: ReadonlyArray<InputSlot>): Fragment =>
  block(Array.map(slots, (slot) => documented(slot.tooltip, property(slot.name, inputCode(graph, slot)))))

const autogrowNamesCode = (names: AutogrowNames): string =>
  AutogrowNames.match(names, {
    Prefix: ({ max, prefix }) => `{ prefix: ${literal(prefix)}, max: ${valueLiteral(max)} }`,
    Names: ({ names: listed }) =>
      `[${Array.join(
        Array.map(listed, (name) => literal(name)),
        ", "
      )}]`
  })

// One input, as the `Graph` constructor call that describes it.
const inputCode = (graph: GraphImport, slot: InputSlot): Fragment => {
  const fallback = <A>(value: A | undefined) => (slot.forceInput ? undefined : value)
  const value = InputSpec.match(slot.spec, {
    Link: ({ types }) =>
      call(
        graph,
        "link",
        Array.map(types, (type) => literal(type))
      ),
    Int: (int) => numberCall(graph, "int", slot, int),
    Float: (float) => numberCall(graph, "float", slot, float),
    String: (text) => call(graph, "string", optionsArgument([["default", fallback(text.default)]])),
    Boolean: (flag) => call(graph, "boolean", optionsArgument([["default", fallback(flag.default)]])),
    Combo: (combo) =>
      isFileList(combo)
        ? call(graph, "file", optionsArgument([["upload", combo.upload]]))
        : call(graph, "combo", [
            `[${Array.join(
              Array.map(combo.options, (choice) => valueLiteral(choice)),
              ", "
            )}]`,
            ...optionsArgument([["default", fallback(startingChoice(combo))]])
          ]),
    DynamicCombo: ({ options }) =>
      call(graph, "dynamicCombo", [
        block(Array.map(options, (option) => property(option.key, inputsCode(graph, fieldSlots(option)))))
      ]),
    DynamicGroup: (group) =>
      call(graph, "dynamicGroup", [
        inputsCode(graph, fieldSlots(group)),
        `{ min: ${valueLiteral(group.min)}, max: ${valueLiteral(group.max)} }`
      ]),
    // The copies' own name is not sent: each is named under the Autogrow.
    Autogrow: ({ min, names, required, template }) =>
      call(graph, "autogrow", [
        inputCode(graph, inputSlot("template", template, required)),
        `{ names: ${autogrowNamesCode(names)}, min: ${valueLiteral(min)} }`
      ]),
    Dynamic: ({ type }) => call(graph, "dynamic", [literal(type)]),
    Opaque: ({ type }) => call(graph, "opaque", [literal(type)])
  })
  return slot.required || ownRequirement(slot.spec) ? value : call(graph, "optional", [value])
}

const outputName = (output: NodeSpec["outputs"][number]) => (String.isNonEmpty(output.name) ? output.name : output.type)

// `name` with `_<slot>` added until it is not taken.
const freeName = (name: string, slot: number, taken: (name: string) => boolean): string =>
  taken(name) ? freeName(`${name}_${slot}`, slot, taken) : name

// Output names, all different, since `build` hands each output back under its
// name: the first output with a name keeps it, and a later one gets its slot
// added (`IMAGE_1`), more than once when another output is called that.
const outputNames = (spec: NodeSpec): ReadonlyArray<string> => {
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

const nodeCode = (graph: GraphImport, spec: NodeSpec): Fragment => {
  const outputs = Array.zipWith(
    outputNames(spec),
    spec.outputs,
    (name, output) => `[${literal(name)}, ${literal(output.type)}]`
  )
  // An input in both the required and the optional group is written once, as
  // the required one, which comes first and is the one ComfyUI reads: an
  // object literal with a key twice does not compile.
  const inputs = Array.dedupeWith(spec.inputs, (slot, other) => slot.name === other.name)
  return code`${graph}.node(${literal(spec.classType)}, ${block([
    spec.displayName === spec.classType ? undefined : property("title", literal(spec.displayName)),
    property("inputs", inputsCode(graph, inputs)),
    // One output stays on its line; several get one each, as formatters lay out an array of arrays.
    property("outputs", outputs.length === 1 ? `[${Array.join(outputs, "")}]` : lines("[", "]", outputs))
  ])})`
}

// Effect's `Hash.string` as of 4.1 (djb2 over UTF-16 units, last to first,
// then `Hash.optimize`), kept here because generated files record it: a
// change in Effect's in-memory hash must not mark every file out of date.
const fingerprint = (text: string): number => {
  const hash = Array.reduceRight(
    Array.getSomes(Array.makeBy(text.length, (i) => String.charCodeAt(text, i))),
    5381,
    (h, unit) => Math.imul(h, 33) ^ unit
  )
  return (hash & 0xbfffffff) | ((hash >>> 1) & 0x40000000)
}

const hashOf = (text: string): string => String.padStart((fingerprint(text) >>> 0).toString(16), 8, "0")

const byName = Order.mapInput(Order.String, (spec: NodeSpec) => spec.classType)

const byClassType = Order.mapInput(Order.String, ([classType]: readonly [string, string]) => classType)

/**
 * Writes `specs` as a module of `Graph` nodes.
 *
 * The module is built with Effect's `Codegen.Module`, which gives each class
 * its export name (made an identifier, with a number added when it is taken
 * or reserved) and the `Graph` import its own (`Graph1` when a class takes
 * `Graph`). A class whose name is an identifier that is not reserved keeps
 * it, and no other class is given it: `delete`, a keyword, is exported as
 * `delete2` when another class is called `delete1`.
 *
 * **Example** (Writing the server's node classes as a module)
 *
 * ```ts import.meta.vitest
 * import { Record, Schema, String } from "effect"
 * import { NodeCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const generated = NodeCodegen.generate(specs, { comfyui: "0.46.0" })
 *
 * String.includes(generated.source, 'export const KSampler = Graph.node("KSampler", {') // => true
 * String.includes(generated.source, "steps: Graph.int({ default: 20, min: 1, max: 10000 })") // => true
 * String.includes(generated.source, "sd_xl_base_1.0.safetensors") // => false
 * Record.has(generated.hashes, "KSampler") // => true
 * ```
 *
 * @since 0.0.0
 * @category writing
 */
export const generate = (specs: Readonly<Record<string, NodeSpec>>, options: Options = {}): Generated => {
  const module = new Codegen.Module()
  const graph = Codegen.importNamed(options.importFrom ?? "effect-comfy/graph", "Graph")
  const metadata = module.declare(metadataName, { exact: true })
  // The classes that keep their names are declared first, each by name, so a
  // name made up for another class (`delete1` for `delete`) is never one a
  // class really has, which the module would export twice.
  const [keeping, renaming] = Array.partition(Array.sort(Record.values(specs), byName), (spec) =>
    keepsName(spec.classType) ? Result.succeed(spec) : Result.fail(spec)
  )
  const nodes = Array.map([...keeping, ...renaming], (spec) => {
    const binding = module.declare(declaredName(spec.classType))
    const declaration = documented(spec.description, code`export const ${binding} = ${nodeCode(graph, spec)}`)
    module.define(binding, [declaration])
    return { classType: spec.classType, binding, declaration }
  })
  // The declarations as the module prints them, which is what each class's hash is of.
  const { roots } = module.finalize(Array.map(nodes, ({ declaration }) => declaration))
  const hashes = Record.fromEntries(
    Array.sort(
      Array.zipWith(nodes, roots, ({ classType }, text) => [classType, hashOf(text)] as const),
      byClassType
    )
  )
  const renamed = Array.filter(
    nodes,
    ({ binding, classType }) => binding.name !== classType && classType !== metadataName && isExportName(classType)
  )
  if (Array.isReadonlyArrayNonEmpty(renamed)) {
    module.add(
      code`// The classes exported above under another name, under their real names.\nexport ${block(
        Array.map(renamed, ({ binding, classType }) => code`${binding} as ${literal(classType)}`)
      )}`
    )
  }
  module.add(
    code`${docComment([
      "What this file was generated from. `comfy codegen --check` compares the",
      "hashes with the server's node classes."
    ])}export const ${metadata} = ${block([
      options.comfyui === undefined ? undefined : property("comfyui", literal(options.comfyui)),
      property(
        "hashes",
        block(Array.map(Record.toEntries(hashes), ([classType, hash]) => property(classType, literal(hash))))
      )
    ])}`
  )
  const header = docComment([
    "ComfyUI's node classes as `Graph` nodes, written by `comfy codegen`.",
    "Run it again rather than editing this file."
  ])
  return { source: `${header}\n${module.print()}`, hashes }
}

// -----------------------------------------------------------------------------
// Checking
// -----------------------------------------------------------------------------

// A string in either quote style, since a formatter may switch them.
const stringPattern = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/u.source
// A key as Codegen.propertyKey writes it: an identifier, a string, or `["__proto__"]`.
const keyPattern = `${stringPattern}|[$\\u200C\\u200D\\p{ID_Continue}]+`
const hashPattern = /"[0-9a-f]{8}"|'[0-9a-f]{8}'/u.source
// Each entry ends with its hash's closing quote, and whitespace between two
// entries belongs to the one `\s*` before or after the comma, so a block that
// is not closed fails in time linear in its length.
const entry = `\\[?(?:${keyPattern})\\]?\\s*:\\s*(?:${hashPattern})`
// The declaration `generate` ends the module with, capturing its hashes when
// it holds an optional `comfyui`, the hashes and nothing else. It starts a
// line, and no text from the server can: a doc comment puts ` * ` before each
// line, and a string cannot hold a line break. So a description, tooltip or
// choice that quotes a hashes block is never read, even when the real one
// cannot be. Global for `String.matchAll`, which clones the regex, so no
// `lastIndex` is shared between calls.
const declaration = new RegExp(
  `(?<=^|\\n)export\\s+const\\s+${metadataName}\\s*=\\s*(?:\\{\\s*(?:comfyui\\s*:\\s*(?:${stringPattern})\\s*,\\s*)?` +
    `hashes\\s*:\\s*\\{\\s*((?:${entry}\\s*,\\s*)*(?:${entry}\\s*)?)\\}\\s*(?:,\\s*)?\\})?`,
  "gu"
)
const hashEntry = new RegExp(`\\[?(${keyPattern})\\]?\\s*:\\s*(${hashPattern})`, "gu")
const decodeQuoted = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

// A quoted key as the same text in double quotes, which JSON reads: `\'`
// needs no escape there, and a bare `"` does. A double-quoted key has no bare
// `"`, so it comes back as written, less any `\'`.
const doubleQuoted = (quoted: string): string =>
  `"${Array.join(
    Array.map(Array.fromIterable(String.matchAll(String.slice(quoted, 1, -1), /\\[\s\S]|[^\\]+/gu)), ([part]) =>
      part === "\\'" ? "'" : String.startsWith(part, "\\") ? part : String.replaceAll(part, '"', '\\"')
    ),
    ""
  )}"`

// A key's text: an identifier as written, a quoted key decoded, or `None` for
// a quoted key JSON cannot read (`\x41`, `\u{1F600}`), since its text is then
// unknown.
const keyText = (written: string): Option.Option<string> =>
  String.startsWith(written, '"') || String.startsWith(written, "'")
    ? decodeQuoted(doubleQuoted(written))
    : Option.some(written)

/**
 * The hashes a generated module records in its `generatedFrom` declaration,
 * or `None` when it has no such declaration, has more than one, or its hashes
 * cannot be read: a line added to the declaration by hand, or a quoted key
 * using an escape JSON does not have (`\x41`), since that key's text is then
 * unknown. A formatter may change the quotes (single or double), the
 * whitespace and the trailing commas; the hashes still read the same.
 *
 * **Example** (Reading back the hashes a module records)
 *
 * ```ts import.meta.vitest
 * import { Option, Schema } from "effect"
 * import { NodeCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const generated = NodeCodegen.generate(specs)
 *
 * NodeCodegen.recordedHashes(generated.source) // => Option.some(generated.hashes)
 * NodeCodegen.recordedHashes("export const x = 1") // => Option.none()
 * ```
 *
 * @since 0.0.0
 * @category checking
 */
export const recordedHashes = (source: string): Option.Option<Record<string, string>> => {
  const declarations = Array.fromIterable(String.matchAll(source, declaration))
  // Two are no module `generate` wrote (one cannot declare a name twice), and
  // either could be the one meant.
  return (declarations.length === 1 ? Array.head(declarations) : Option.none()).pipe(
    Option.flatMap(([, body]) => Option.fromUndefinedOr(body)),
    Option.flatMap((body) =>
      Option.all(
        Array.map(Array.fromIterable(String.matchAll(body, hashEntry)), ([, written = "", quotedHash = ""]) =>
          Option.map(keyText(written), (key) => Tuple.make(key, String.slice(quotedHash, 1, -1)))
        )
      )
    ),
    Option.map((entries) => Record.fromEntries(entries))
  )
}

/**
 * How a generated module differs from a server's node classes: classes whose
 * hash changed, classes the server has that the module does not, and classes
 * the module has that the server no longer does. Each list is sorted.
 *
 * @since 0.0.0
 * @category checking
 */
export interface Drift {
  readonly changed: ReadonlyArray<string>
  readonly added: ReadonlyArray<string>
  readonly removed: ReadonlyArray<string>
}

const sortedNames = (names: ReadonlyArray<string>) => Array.sort(names, Order.String)

/**
 * Compares the hashes a module records with ones generated now.
 *
 * **Example** (Telling which classes changed since a module was written)
 *
 * ```ts import.meta.vitest
 * import { NodeCodegen } from "effect-comfy/graph"
 *
 * const recorded = { KSampler: "1a2b3c4d", SaveImage: "5e6f7a8b", OldNode: "00c0ffee" }
 * const current = { KSampler: "1a2b3c4d", SaveImage: "99999999", NewNode: "0badf00d" }
 *
 * NodeCodegen.drift(recorded, current) // => { changed: ["SaveImage"], added: ["NewNode"], removed: ["OldNode"] }
 * ```
 *
 * @since 0.0.0
 * @category checking
 */
export const drift = (
  recorded: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>
): Drift => ({
  changed: sortedNames(
    Array.filter(Record.keys(current), (name) =>
      Option.exists(Record.get(recorded, name), (hash) => hash !== current[name])
    )
  ),
  added: sortedNames(Array.difference(Record.keys(current), Record.keys(recorded))),
  removed: sortedNames(Array.difference(Record.keys(recorded), Record.keys(current)))
})

/**
 * A generated module no longer matches the server's node classes.
 *
 * @since 0.0.0
 * @category errors
 */
export class Outdated extends Schema.TaggedError<Outdated, { readonly brand: unique symbol }>()("Outdated", {
  file: Schema.String,
  changed: Schema.Array(Schema.String),
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String)
}) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    const parts = Array.filter(
      [
        ["changed", this.changed],
        ["new on the server", this.added],
        ["gone from the server", this.removed]
      ] as const,
      ([, names]) => Array.isReadonlyArrayNonEmpty(names)
    )
    return `${this.file} is out of date (${Array.join(
      Array.map(parts, ([label, names]) => `${label}: ${Array.join(names, ", ")}`),
      "; "
    )}); generate it again`
  }
}

/**
 * A file has no hashes `recordedHashes` can read, so it cannot be compared
 * with a server's node classes: it was not written by `generate`, or was
 * edited by hand.
 *
 * @since 0.0.0
 * @category errors
 */
export class Unreadable extends Schema.TaggedError<Unreadable, { readonly brand: unique symbol }>()("Unreadable", {
  file: Schema.String
}) {
  /**
   * @since 0.0.0
   */
  override get message(): string {
    return `cannot find the hashes in ${this.file}; generate it again`
  }
}

/**
 * Whether a drift has nothing in it.
 *
 * **Example** (Checking whether a module is up to date)
 *
 * ```ts import.meta.vitest
 * import { NodeCodegen } from "effect-comfy/graph"
 *
 * const recorded = { KSampler: "1a2b3c4d" }
 *
 * NodeCodegen.isUpToDate(NodeCodegen.drift(recorded, { KSampler: "1a2b3c4d" })) // => true
 * NodeCodegen.isUpToDate(NodeCodegen.drift(recorded, { KSampler: "99999999" })) // => false
 * ```
 *
 * @since 0.0.0
 * @category checking
 */
export const isUpToDate = (changes: Drift): boolean =>
  !Array.isReadonlyArrayNonEmpty(changes.changed) &&
  !Array.isReadonlyArrayNonEmpty(changes.added) &&
  !Array.isReadonlyArrayNonEmpty(changes.removed)

const within = (module: string, name: string) => module === name || String.startsWith(module, `${name}.`)

/**
 * Keeps the classes of the named Python modules: a module matches its name,
 * the modules inside it (`comfy_extras` matches `comfy_extras.nodes_upscale_model`),
 * and a custom node by its folder (`comfyui-kjnodes` matches
 * `custom_nodes.comfyui-kjnodes`). With no names, keeps every class.
 *
 * **Example** (Keeping the classes of a module and of a custom node)
 *
 * ```ts import.meta.vitest
 * import { Record, Schema } from "effect"
 * import { NodeCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 *
 * Record.keys(NodeCodegen.selectModules(specs, ["comfy_extras"])) // => ["ImageScaleBy"]
 * Record.keys(NodeCodegen.selectModules(specs, ["example"])) // => ["ExampleDynamic"]
 * ```
 *
 * @since 0.0.0
 * @category writing
 */
export const selectModules = (
  specs: Readonly<Record<string, NodeSpec>>,
  modules: ReadonlyArray<string>
): Record<string, NodeSpec> => {
  return Array.isReadonlyArrayNonEmpty(modules)
    ? Record.filter(specs, (spec) =>
        Array.some(modules, (name) => within(spec.module, name) || within(spec.module, `custom_nodes.${name}`))
      )
    : { ...specs }
}
