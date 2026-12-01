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
 * file names. A class's description and an input's tooltip become doc
 * comments, so an editor shows them on hover; they come from the server
 * the module is generated from.
 *
 * Everything here is pure: `generate` builds its `Codegen.Module` and
 * prints it in one call.
 *
 * @since 0.0.0
 */
import { Array, Codegen, Option, Order, Predicate, Record, Schema, String } from "effect"
import { InputSpec, type InputSlot, type NodeSpec } from "../workflow/NodeSpec.ts"

// -----------------------------------------------------------------------------
// Writing
// -----------------------------------------------------------------------------

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  /** Where the module imports `Graph` from. Defaults to `effect-comfy/graph`. */
  readonly importFrom?: string
  /** The ComfyUI version the definitions came from, from `GET /system_stats`. */
  readonly comfyui?: string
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

// What JavaScript takes as an identifier, as Codegen.propertyKey reads it:
// zero-width joiners (U+200C, U+200D) may follow the first character.
const isIdentifier = (name: string): boolean => /^[$_\p{ID_Start}][$‌‍\p{ID_Continue}]*$/u.test(name)

// A module can export any string name except one with a lone surrogate, which
// Python's strings allow and JavaScript's export names do not.
const isExportName = (name: string): boolean => !/\p{Surrogate}/u.test(name)

const { code, docComment, indent, join, literal, propertyKey } = Codegen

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

// A lone surrogate, which Python's strings allow, cannot be written as UTF-8.
const wellFormed = String.replaceAll(/\p{Surrogate}/gu, "\uFFFD")

// The server's text as a doc comment above `fragment`, or nothing when there is
// none. `docComment` escapes `*/`, so no text can end the comment early.
const documented = (text: string | undefined, fragment: Fragment): Fragment =>
  code`${docComment(wellFormed(text ?? ""))}${fragment}`

// A file name ends in an extension that starts with a letter (`.safetensors`,
// `.png`), or has a folder in it; sampler and scheduler names do neither.
const looksLikeFile = (choice: string | number): boolean =>
  Predicate.isString(choice) && (/\.[A-Za-z][A-Za-z0-9]{0,11}$/.test(choice) || /[/\\]/.test(choice))

const isFileList = (combo: Extract<InputSpec, { readonly _tag: "Combo" }>): boolean =>
  combo.upload !== undefined ||
  !Array.isReadonlyArrayNonEmpty(combo.options) ||
  Array.some(combo.options, (choice) => looksLikeFile(choice))

// A whole number past 2^53 is written as the exact value it holds. The
// shortest text that reads back as it, which is what `literal` writes, has
// digits it does not hold: ComfyUI's largest seed, 2^64 - 1, arrives from
// JSON as 2^64, which `literal` writes as 18446744073709552000.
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
            // The editor starts a choice at its default, or else at the first choice.
            ...optionsArgument([["default", fallback(combo.default ?? combo.options[0])]])
          ]),
    Dynamic: ({ type }) => call(graph, "dynamic", [literal(type)]),
    Opaque: ({ type }) => call(graph, "opaque", [literal(type)])
  })
  // A dynamic input can already be left out.
  return slot.required || InputSpec.guards.Dynamic(slot.spec) ? value : call(graph, "optional", [value])
}

const outputName = (output: NodeSpec["outputs"][number]) => (String.isNonEmpty(output.name) ? output.name : output.type)

// Output names, made unique by adding the slot to a repeated one.
const outputNames = (spec: NodeSpec): ReadonlyArray<string> =>
  Array.map(spec.outputs, (output, slot) =>
    Array.some(Array.take(spec.outputs, slot), (earlier) => outputName(earlier) === outputName(output))
      ? `${outputName(output)}_${slot}`
      : outputName(output)
  )

const nodeCode = (graph: GraphImport, spec: NodeSpec): Fragment => {
  const outputs = Array.zipWith(
    outputNames(spec),
    spec.outputs,
    (name, output) => `[${literal(name)}, ${literal(output.type)}]`
  )
  return code`${graph}.node(${literal(spec.classType)}, ${block([
    spec.displayName === spec.classType ? undefined : property("title", literal(spec.displayName)),
    property(
      "inputs",
      block(Array.map(spec.inputs, (slot) => documented(slot.tooltip, property(slot.name, inputCode(graph, slot)))))
    ),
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

const hashOf = (text: string): string => String.padStart(8, "0")((fingerprint(text) >>> 0).toString(16))

// The module declares names in this order, each taking the first free one:
// identifiers first, so a class whose name is one keeps it and a made-up name
// never takes another class's real one; then by name.
const declarationOrder = Order.combine(
  Order.mapInput(Order.Boolean, (spec: NodeSpec) => !isIdentifier(spec.classType)),
  Order.mapInput(Order.String, (spec: NodeSpec) => spec.classType)
)

const byClassType = Order.mapInput(Order.String, ([classType]: readonly [string, string]) => classType)

/**
 * Writes `specs` as a module of `Graph` nodes.
 *
 * The module is built with Effect's `Codegen.Module`, which gives each class
 * its export name (made an identifier, with a number added when it is taken
 * or reserved) and the `Graph` import its own (`Graph1` when a class takes
 * `Graph`).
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
 * String.includes('export const KSampler = Graph.node("KSampler", {')(generated.source) // => true
 * String.includes("steps: Graph.int({ default: 20, min: 1, max: 10000 })")(generated.source) // => true
 * String.includes("sd_xl_base_1.0.safetensors")(generated.source) // => false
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
  const nodes = Array.map(Array.sort(Record.values(specs), declarationOrder), (spec) => {
    const binding = module.declare(spec.classType)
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

// A key is an identifier, a string, or `["__proto__"]`, as Codegen.propertyKey writes them.
// Global so the last block is the one read: a doc comment above could quote one.
const hashesBlock =
  /hashes:\s*\{((?:\s*\[?(?:"(?:[^"\\]|\\.)*"|[$\w‌‍\p{ID_Continue}]+)\]?\s*:\s*"[0-9a-f]{8}"\s*,?)*)\s*\}/gu
const hashEntry = /\[?("(?:[^"\\]|\\.)*"|[$\w‌‍\p{ID_Continue}]+)\]?\s*:\s*"([0-9a-f]{8})"/gu
const decodeQuoted = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

/**
 * The hashes a generated module records, or `None` when it records none.
 * Reformatting the module does not change them.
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
export const recordedHashes = (source: string): Option.Option<Record<string, string>> =>
  Option.map(Array.last(Array.fromIterable(String.matchAll(hashesBlock)(source))), ([, body = ""]) =>
    Record.fromEntries(
      Array.map(Array.fromIterable(String.matchAll(hashEntry)(body)), ([, key = "", hash = ""]) => [
        String.startsWith('"')(key) ? Option.getOrElse(decodeQuoted(key), () => key) : key,
        hash
      ])
    )
  )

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
    )}); run comfy codegen again`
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

const within = (module: string, name: string) => module === name || String.startsWith(`${name}.`)(module)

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
