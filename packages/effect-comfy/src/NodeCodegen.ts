/**
 * Writes a server's node classes as a TypeScript module of `Graph` nodes,
 * which `comfy codegen` saves for `Graph.build` to use.
 *
 * The module is plain data, one `Graph.node` per class, exported under the
 * class name (made an identifier when it is not one, and also exported under
 * its real name, so `Nodes["Image Save|pysssss"]` works). It ends with
 * `generatedFrom`: the ComfyUI version, and a short hash per class of what
 * was written for it. `drift` compares those hashes with a server's, which
 * is how `comfy codegen --check` tells when the file is out of date. Server
 * files (model and image lists) are never written, so adding a model changes
 * nothing.
 *
 * Choice lists that list server files are typed as any string (`Graph.file`):
 * a list with an upload option, an empty list, or one whose choices look like
 * file names. Descriptions and tooltips are not copied.
 *
 * Everything here is pure.
 *
 * @since 0.0.0
 */
import { Array, Codegen, Option, Order, Predicate, Record, Schema, String } from "effect"
import { InputSpec, type InputSlot, type NodeSpec } from "./NodeSpec.ts"

// -----------------------------------------------------------------------------
// Writing
// -----------------------------------------------------------------------------

/**
 * @since 0.0.0
 * @category models
 */
export interface Options {
  /** Where the module imports `Graph` from. Defaults to `effect-comfy`. */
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

// Names a class's export can never take: JavaScript's reserved words, and the
// module's own two names.
const reservedNames: ReadonlyArray<string> = [
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "arguments",
  "eval",
  "undefined",
  "Graph",
  metadataName
]

// What JavaScript takes as an identifier, as Codegen.propertyKey reads it:
// zero-width joiners (U+200C, U+200D) may follow the first character.
const isIdentifier = (name: string): boolean => /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(name)

// A module can export any string name except one with a lone surrogate, which
// Python's strings allow and JavaScript's export names do not.
const isExportName = (name: string): boolean => !/\p{Surrogate}/u.test(name)

const { literal, propertyKey } = Codegen

// Indents every line after the first, for nesting a multi-line item.
const indent = String.replaceAll("\n", "\n  ")

// `open` and `close` around the items, one per line, leaving out `undefined` ones.
const lines = (open: string, close: string, items: ReadonlyArray<string | undefined>): string => {
  const present = Array.filter(items, (item) => Predicate.isNotUndefined(item))
  return Array.isReadonlyArrayNonEmpty(present)
    ? `${open}\n  ${Array.join(
        Array.map(present, (item) => indent(item)),
        ",\n  "
      )}\n${close}`
    : `${open}${close}`
}

// `{ ... }` with one item per line, leaving out `undefined` ones, or `{}`.
const block = (items: ReadonlyArray<string | undefined>): string => lines("{", "}", items)

const property = (name: string, value: string): string => `${propertyKey(name)}: ${value}`

// A file name ends in an extension that starts with a letter (`.safetensors`,
// `.png`), or has a folder in it; sampler and scheduler names do neither.
const looksLikeFile = (choice: string | number): boolean =>
  Predicate.isString(choice) && (/\.[A-Za-z][A-Za-z0-9]{0,11}$/.test(choice) || /[/\\]/.test(choice))

const isFileList = (combo: Extract<InputSpec, { readonly _tag: "Combo" }>): boolean =>
  combo.upload !== undefined ||
  !Array.isReadonlyArrayNonEmpty(combo.options) ||
  Array.some(combo.options, (choice) => looksLikeFile(choice))

type Field = readonly [name: string, value: string | number | boolean | undefined]

const isSet = (field: Field): field is readonly [string, string | number | boolean] => field[1] !== undefined

// `{ default: 20, min: 1 }` with the fields that are set, as the only argument, or none.
const optionsArgument = (fields: ReadonlyArray<Field>): ReadonlyArray<string> => {
  const set = Array.filter(fields, (field) => isSet(field))
  return Array.isReadonlyArrayNonEmpty(set)
    ? [
        `{ ${Array.join(
          Array.map(set, ([key, value]) => `${key}: ${literal(value)}`),
          ", "
        )} }`
      ]
    : []
}

type NumberSpec = Extract<InputSpec, { readonly _tag: "Int" | "Float" }>

const call = (name: string, args: ReadonlyArray<string>): string => `Graph.${name}(${Array.join(args, ", ")})`

const numberCall = (name: string, slot: InputSlot, spec: NumberSpec): string =>
  call(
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
const inputCode = (slot: InputSlot): string => {
  const fallback = <A>(value: A | undefined) => (slot.forceInput ? undefined : value)
  const value = InputSpec.match(slot.spec, {
    Link: ({ types }) => call("link", Array.map(types, literal)),
    Int: (int) => numberCall("int", slot, int),
    Float: (float) => numberCall("float", slot, float),
    String: (text) => call("string", optionsArgument([["default", fallback(text.default)]])),
    Boolean: (flag) => call("boolean", optionsArgument([["default", fallback(flag.default)]])),
    Combo: (combo) =>
      isFileList(combo)
        ? call("file", optionsArgument([["upload", combo.upload]]))
        : call("combo", [
            `[${Array.join(Array.map(combo.options, literal), ", ")}]`,
            // The editor starts a choice at its default, or else at the first choice.
            ...optionsArgument([["default", fallback(combo.default ?? combo.options[0])]])
          ]),
    Dynamic: ({ type }) => call("dynamic", [literal(type)]),
    Opaque: ({ type }) => call("opaque", [literal(type)])
  })
  // A dynamic input can already be left out.
  return slot.required || InputSpec.guards.Dynamic(slot.spec) ? value : call("optional", [value])
}

const outputName = (output: NodeSpec["outputs"][number]) => (String.isNonEmpty(output.name) ? output.name : output.type)

// Output names, made unique by adding the slot to a repeated one.
const outputNames = (spec: NodeSpec): ReadonlyArray<string> =>
  Array.map(spec.outputs, (output, slot) =>
    Array.some(Array.take(spec.outputs, slot), (earlier) => outputName(earlier) === outputName(output))
      ? `${outputName(output)}_${slot}`
      : outputName(output)
  )

const nodeCode = (spec: NodeSpec): string => {
  const outputs = Array.zipWith(
    outputNames(spec),
    spec.outputs,
    (name, output) => `[${literal(name)}, ${literal(output.type)}]`
  )
  return `Graph.node(${literal(spec.classType)}, ${block([
    spec.displayName === spec.classType ? undefined : property("title", literal(spec.displayName)),
    property("inputs", block(Array.map(spec.inputs, (slot) => property(slot.name, inputCode(slot))))),
    // One output stays on its line; several get one each, as formatters lay out an array of arrays.
    property("outputs", outputs.length === 1 ? `[${Array.join(outputs, "")}]` : lines("[", "]", outputs))
  ])})`
}

// The class name as an identifier: other characters become `_`, and a name
// already taken gets a number.
const exportName = (classType: string, taken: Readonly<Record<string, true>>): string => {
  const sanitized = String.replaceAll(/[^$\p{ID_Continue}]/gu, "_")(classType)
  const base = /^[$_\p{ID_Start}]/u.test(sanitized) ? sanitized : `_${sanitized}`
  const free = (n: number): string => {
    const candidate = n === 1 ? base : `${base}${n}`
    return Record.has(taken, candidate) ? free(n + 1) : candidate
  }
  return free(1)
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

// Identifiers first, so a class whose name is one keeps it and a made-up
// name never takes another class's real one; then by name.
const declarationOrder = Order.combine(
  Order.mapInput(Order.Boolean, (spec: NodeSpec) => !isIdentifier(spec.classType)),
  Order.mapInput(Order.String, (spec: NodeSpec) => spec.classType)
)

/**
 * Writes `specs` as a module of `Graph` nodes.
 *
 * @since 0.0.0
 * @category writing
 */
export const generate = (specs: Readonly<Record<string, NodeSpec>>, options: Options = {}): Generated => {
  const reserved = Record.fromEntries(Array.map(reservedNames, (name) => [name, true] as const))
  // Each class takes the first free name, so the names taken so far are the state.
  const [, declarations] = Array.mapAccum(
    Array.sort(Record.values(specs), declarationOrder),
    reserved,
    (taken, spec) => {
      const name = exportName(spec.classType, taken)
      return [
        Record.set(taken, name, true as const),
        { classType: spec.classType, name, code: `export const ${name} = ${nodeCode(spec)}` }
      ]
    }
  )
  const hashes = Record.fromEntries(
    Array.sort(
      Array.map(declarations, ({ classType, code }) => [classType, hashOf(code)] as const),
      Order.mapInput(Order.String, ([classType]: readonly [string, string]) => classType)
    )
  )
  const renamed = Array.filter(
    declarations,
    ({ classType, name }) => name !== classType && classType !== metadataName && isExportName(classType)
  )
  const sections = [
    [
      "/**",
      " * ComfyUI's node classes as `Graph` nodes, written by `comfy codegen`.",
      " * Run it again rather than editing this file.",
      " */",
      `import { Graph } from ${literal(options.importFrom ?? "effect-comfy")}`
    ],
    ...Array.map(declarations, ({ code }) => [code]),
    ...(Array.isReadonlyArrayNonEmpty(renamed)
      ? [
          [
            "// The classes exported above under another name, under their real names.",
            `export ${block(Array.map(renamed, ({ classType, name }) => `${name} as ${literal(classType)}`))}`
          ]
        ]
      : []),
    [
      "/**",
      " * What this file was generated from. `comfy codegen --check` compares the",
      " * hashes with the server's node classes.",
      " */",
      `export const ${metadataName} = ${block([
        options.comfyui === undefined ? undefined : property("comfyui", literal(options.comfyui)),
        property(
          "hashes",
          block(Array.map(Record.toEntries(hashes), ([classType, hash]) => property(classType, literal(hash))))
        )
      ])}`
    ]
  ]
  return {
    source: `${Array.join(
      Array.map(sections, (section) => Array.join(section, "\n")),
      "\n\n"
    )}\n`,
    hashes
  }
}

// -----------------------------------------------------------------------------
// Checking
// -----------------------------------------------------------------------------

// A key is an identifier, a string, or `["__proto__"]`, as Codegen.propertyKey writes them.
const hashesBlock =
  /hashes:\s*\{((?:\s*\[?(?:"(?:[^"\\]|\\.)*"|[$\w‌‍\p{ID_Continue}]+)\]?\s*:\s*"[0-9a-f]{8}"\s*,?)*)\s*\}/u
const hashEntry = /\[?("(?:[^"\\]|\\.)*"|[$\w‌‍\p{ID_Continue}]+)\]?\s*:\s*"([0-9a-f]{8})"/gu
const decodeQuoted = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

/**
 * The hashes a generated module records, or `None` when it records none.
 * Reformatting the module does not change them.
 *
 * @since 0.0.0
 * @category checking
 */
export const recordedHashes = (source: string): Option.Option<Record<string, string>> =>
  Option.map(Option.fromNullishOr(hashesBlock.exec(source)), ([, body = ""]) =>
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
