/**
 * Writes a server's node classes as a TypeScript module of `Graph` nodes,
 * which `comfy codegen` saves to write workflows with.
 *
 * The module is one `Graph.node` declaration per class, built with Effect's
 * `Codegen.Module`. Each class is exported under its name, made an identifier
 * when it is not one or is taken (and then also exported under its real name,
 * so `Nodes["Image Save|pysssss"]` works). It ends with
 * `generatedFrom`: the ComfyUI version, and a short hash per class of what
 * was written for it. `drift` compares those hashes with a server's, which
 * is how `comfy codegen --check` tells when the file is out of date. Server
 * files (model and image lists) are never written, so adding a model changes
 * nothing.
 *
 * Choice lists that list server files are typed as any string (`Graph.file`): a
 * list with an upload option, an empty list, one whose choices look like file
 * names, with an extension (`SD1.5/model.safetensors`), or `VAELoader`'s and
 * `TrainLoraNode`'s, which are never empty. A list of folders cannot be told from
 * a fixed list, and is typed by its choices. A class's description and an input's tooltip become doc
 * comments, so an editor shows them on hover; they come from the server the
 * module is generated from. A character of the server's that takes no room on
 * screen (a zero-width or direction-changing character, a filler) is never
 * written raw: a string holds its escape, a doc comment the escape's text, and
 * a name that holds one is quoted or made an identifier without it.
 *
 * A project that uses a few dozen classes writes only those: `selectClasses`
 * picks them from a node list, and `fetchClasses` asks a server for each,
 * one at a time, rather than for the whole node list, which is several
 * megabytes on a server with many custom nodes.
 *
 * `generate` is pure: it builds its `Codegen.Module` and prints it in one
 * call. `sync` and `check` are the steps `comfy codegen` takes with the file,
 * over Effect's `FileSystem`, so a build script can take them too.
 *
 * @since 0.0.0
 */
import {
  Array,
  Codegen,
  Effect,
  FileSystem,
  Option,
  Order,
  type PlatformError,
  Predicate,
  Random,
  Record,
  Result,
  Schema,
  String,
  Tuple
} from "effect"
import * as Closest from "../internal/closest.ts"
import { listed } from "../internal/listed.ts"
import { hashOf } from "./internal/fingerprint.ts"
import {
  commentText,
  declareClasses,
  exportsRealName,
  fieldSlots,
  isFileList,
  isWidget,
  jsonLiteral,
  literal,
  metadataName,
  nodeSlots,
  outputNames,
  ownRequirement,
  propertyKey,
  sentDefault,
  templateSlot,
  valueLiteral
} from "./internal/nodeModule.ts"
import {
  AutogrowNames,
  fromDefinition,
  InputSpec,
  type InputSlot,
  type NodeSpec,
  type ObjectInfo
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
  /** The ComfyUI version the definitions came from, from `GET /api/system_stats`. */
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

const { code, docComment, indent, join } = Codegen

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

// The server's text as a doc comment above `fragment`, or nothing when there is
// none. `docComment` escapes `*/`, so no text can end the comment early.
const documented = (text: string | undefined, fragment: Fragment): Fragment =>
  code`${docComment(commentText(text ?? ""))}${fragment}`

type Field = readonly [name: string, value: Schema.Json | undefined]

const isSet = (field: Field): field is readonly [string, Schema.Json] => field[1] !== undefined

// `{ default: 20, min: 1 }` with the fields that are set, as the only argument, or none.
const optionsArgument = (fields: ReadonlyArray<Field>): ReadonlyArray<string> => {
  const set = Array.filter(fields, (field) => isSet(field))
  return Array.isReadonlyArrayNonEmpty(set)
    ? [
        `{ ${Array.join(
          Array.map(set, ([key, value]) => `${key}: ${jsonLiteral(value)}`),
          ", "
        )} }`
      ]
    : []
}

// The types of output an input takes, when it was declared with more than its own.
const linksOf = ({ socketType }: InputSlot): Field => [
  "links",
  socketType === undefined ? undefined : String.split(socketType, ",")
]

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
      ["default", sentDefault(slot)],
      ["min", spec.min],
      ["max", spec.max],
      ["control", spec.control || undefined],
      linksOf(slot)
    ])
  )

// Inputs as an object of `Graph` constructor calls, each with its tooltip.
const inputsCode = (graph: GraphImport, slots: ReadonlyArray<InputSlot>): Fragment =>
  block(Array.map(slots, (slot) => documented(slot.tooltip, property(slot.name, inputCode(graph, slot)))))

const autogrowNamesCode = (names: AutogrowNames): string =>
  AutogrowNames.match(names, {
    Prefix: ({ max, prefix }) => `{ prefix: ${literal(prefix)}, max: ${valueLiteral(max)} }`,
    Names: (given) =>
      `[${Array.join(
        Array.map(given.names, (name) => literal(name)),
        ", "
      )}]`
  })

// One input, as the `Graph` constructor call that describes it.
const inputCode = (graph: GraphImport, slot: InputSlot): Fragment => {
  const value = InputSpec.match(slot.spec, {
    Link: ({ types }) =>
      isWidget(slot)
        ? call(graph, "widget", [
            literal(Array.join(types, ",")),
            ...optionsArgument([
              ["default", sentDefault(slot)],
              ["links", types.length > 1 ? types : undefined]
            ])
          ])
        : call(
            graph,
            "link",
            Array.map(types, (type) => literal(type))
          ),
    Int: (int) => numberCall(graph, "int", slot, int),
    Float: (float) => numberCall(graph, "float", slot, float),
    String: () => call(graph, "string", optionsArgument([["default", sentDefault(slot)], linksOf(slot)])),
    Boolean: () => call(graph, "boolean", optionsArgument([["default", sentDefault(slot)], linksOf(slot)])),
    Combo: (combo) =>
      isFileList(combo)
        ? call(
            graph,
            "file",
            optionsArgument([["upload", combo.upload], ["multiselect", combo.multiselect], linksOf(slot)])
          )
        : call(graph, "combo", [
            `[${Array.join(
              Array.map(combo.options, (choice) => valueLiteral(choice)),
              ", "
            )}]`,
            ...optionsArgument([["default", sentDefault(slot)], ["multiselect", combo.multiselect], linksOf(slot)])
          ]),
    DynamicCombo: ({ options }) =>
      call(graph, "dynamicCombo", [
        // The first option of each key, which is the one ComfyUI reads.
        block(
          Array.map(
            Array.dedupeWith(options, (option, other) => option.key === other.key),
            (option) => property(option.key, inputsCode(graph, fieldSlots(option)))
          )
        )
      ]),
    DynamicGroup: (group) =>
      call(graph, "dynamicGroup", [
        inputsCode(graph, fieldSlots(group)),
        `{ min: ${valueLiteral(group.min)}, max: ${valueLiteral(group.max)} }`
      ]),
    // The copies' own name is not sent: each is named under the Autogrow.
    Autogrow: (grow) =>
      call(graph, "autogrow", [
        inputCode(graph, templateSlot(grow)),
        `{ names: ${autogrowNamesCode(grow.names)}, min: ${valueLiteral(grow.min)} }`
      ]),
    Dynamic: ({ type }) => call(graph, "dynamic", [literal(type)]),
    Opaque: ({ type }) => call(graph, "opaque", [literal(type)])
  })
  return slot.required || ownRequirement(slot.spec) ? value : call(graph, "optional", [value])
}

const nodeCode = (graph: GraphImport, spec: NodeSpec): Fragment => {
  const outputs = Array.zipWith(
    outputNames(spec),
    spec.outputs,
    (name, output) => `[${literal(name)}, ${literal(output.type)}]`
  )
  return code`${graph}.node(${literal(spec.classType)}, ${block([
    spec.displayName === spec.classType ? undefined : property("title", literal(spec.displayName)),
    property("inputs", inputsCode(graph, nodeSlots(spec))),
    // One output stays on its line; several get one each, as formatters lay out an array of arrays.
    property("outputs", outputs.length === 1 ? `[${Array.join(outputs, "")}]` : lines("[", "]", outputs))
  ])})`
}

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
  const { classes, metadata, module } = declareClasses(specs)
  const graph = Codegen.importNamed(options.importFrom ?? "effect-comfy/graph", "Graph")
  const declarationOf = (spec: NodeSpec, name: Fragment): Fragment =>
    documented(spec.description, code`export const ${name} = ${nodeCode(graph, spec)}`)
  for (const declared of classes) {
    module.define(declared.binding, [declarationOf(declared.spec, code`${declared.binding}`)])
  }
  // Each class's hash is of its declaration as a module that has no class named
  // `Graph` prints it: the name the import takes beside one is not the class's.
  const { roots } = new Codegen.Module().finalize(
    Array.map(classes, (declared) => declarationOf(declared.spec, declared.binding.name))
  )
  const hashes = Record.fromEntries(
    Array.sort(
      Array.zipWith(classes, roots, ({ spec }, text) => [spec.classType, hashOf(text)] as const),
      byClassType
    )
  )
  const renamed = Array.filter(classes, (declared) => exportsRealName(declared))
  if (Array.isReadonlyArrayNonEmpty(renamed)) {
    module.add(
      code`// The classes exported above under another name, under their real names.\nexport ${block(
        Array.map(renamed, ({ binding, spec }) => code`${binding} as ${literal(spec.classType)}`)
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

// -----------------------------------------------------------------------------
// Selecting
// -----------------------------------------------------------------------------

/**
 * Node classes asked for that the node classes they were picked from lack:
 * a name mistyped, a custom node that is not installed, a class an older
 * ComfyUI does not have, or one whose definition fails. Each is named with
 * the classes nearest to it, by class name or display name (`closest`), or
 * none when no class is near.
 *
 * @since 0.0.4
 * @category errors
 */
export class MissingNodeClasses extends Schema.TaggedError<MissingNodeClasses, { readonly brand: unique symbol }>()(
  "MissingNodeClasses",
  {
    missing: Schema.Array(Schema.Struct({ classType: Schema.String, closest: Schema.Array(Schema.String) }))
  }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    return `the node classes have no ${listed(
      Array.map(this.missing, ({ classType, closest }) =>
        Array.match(closest, {
          onEmpty: () => classType,
          onNonEmpty: (nearest) => `${classType} (did you mean ${listed(nearest, "or")}?)`
        })
      ),
      "or"
    )}`
  }
}

/**
 * The specs of exactly `classes`, each once, or `MissingNodeClasses` naming
 * every one of them `specs` lacks. No other class comes along: an input
 * takes links by their type, never by the class that makes them, so a class
 * is written without the classes it is used with.
 *
 * **Example** (Writing only the classes a project uses)
 *
 * ```ts import.meta.vitest
 * import { Effect, Record, Schema } from "effect"
 * import { NodeCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const used = Effect.runSync(NodeCodegen.selectClasses(specs, ["KSampler", "SaveImage"]))
 *
 * Record.keys(used) // => ["KSampler", "SaveImage"]
 * ```
 *
 * **Example** (Telling which classes a node list lacks)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { NodeCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const error = Effect.runSync(Effect.flip(NodeCodegen.selectClasses(specs, ["KSamplr", "SaveImage", "MadeUp"])))
 *
 * error.message // => "the node classes have no KSamplr (did you mean KSampler?) or MadeUp"
 * ```
 *
 * @since 0.0.4
 * @category selecting
 */
export const selectClasses = (
  specs: Readonly<Record<string, NodeSpec>>,
  classes: ReadonlyArray<string>
): Effect.Effect<Record<string, NodeSpec>, MissingNodeClasses> => {
  const [found, missing] = Array.partition(Array.dedupe(classes), (classType) =>
    Result.fromOption(
      Option.map(Record.get(specs, classType), (spec) => Tuple.make(classType, spec)),
      () => classType
    )
  )
  if (!Array.isReadonlyArrayNonEmpty(missing)) {
    return Effect.succeed(Record.fromEntries(found))
  }
  const known = Record.values(specs)
  return Effect.fail(
    new MissingNodeClasses({
      missing: Array.map(missing, (classType) => ({
        classType,
        closest: Array.map(
          Closest.closest(classType, known, (spec) => [spec.classType, spec.displayName]),
          (spec) => spec.classType
        )
      }))
    })
  )
}

/**
 * @since 0.0.4
 * @category models
 */
export interface FetchOptions {
  /** How many classes to ask for at once. Defaults to 4. */
  readonly concurrency?: number | undefined
}

/**
 * The specs of exactly `classes`, each asked for on its own with `fetch`, a
 * few at a time, rather than the whole node list: pass it
 * `(nodeClass) => comfy("GetObjectInfo", { nodeClass })`. ComfyUI answers a
 * class it lacks with `{}`, and so does the client for one whose definition
 * fails there. That fails with `MissingNodeClasses` naming every such class,
 * so a module is never written without them. Its suggestions come from the
 * classes asked for, as the server names no others. A failure of `fetch`
 * fails the whole, and stops the rest.
 *
 * **Example** (Asking a server for the classes a project uses)
 *
 * ```ts import.meta.vitest
 * import { Effect, Record } from "effect"
 * import { ComfyClient } from "effect-comfy"
 * import { NodeCodegen } from "effect-comfy/graph"
 * import { FakeComfy } from "effect-comfy/testing"
 *
 * const program = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return yield* NodeCodegen.fetchClasses(["KSampler", "SaveImage"], (nodeClass) =>
 *     comfy("GetObjectInfo", { nodeClass })
 *   )
 * })
 * const specs = await Effect.runPromise(program.pipe(Effect.provide(FakeComfy.layerClient)))
 *
 * Record.keys(specs) // => ["KSampler", "SaveImage"]
 * ```
 *
 * @since 0.0.4
 * @category selecting
 */
export const fetchClasses = <E, R>(
  classes: ReadonlyArray<string>,
  fetch: (nodeClass: string) => Effect.Effect<ObjectInfo, E, R>,
  options?: FetchOptions
): Effect.Effect<Record<string, NodeSpec>, MissingNodeClasses | E, R> =>
  Effect.flatMap(
    Effect.forEach(
      Array.dedupe(classes),
      (classType) =>
        Effect.map(fetch(classType), (found) =>
          Option.map(Record.get(found, classType), (definition) =>
            Tuple.make(classType, fromDefinition(classType, definition))
          )
        ),
      { concurrency: options?.concurrency ?? 4 }
    ),
    (fetched) => selectClasses(Record.fromEntries(Array.getSomes(fetched)), classes)
  )

// -----------------------------------------------------------------------------
// Files
// -----------------------------------------------------------------------------

/**
 * Writes the module `generate` writes for `specs` to `path`, unless the file
 * already holds exactly that, and says whether it wrote it. A file that is
 * not there is written, and so is one changed since, by a formatter too. The
 * module is written beside the file and then takes its place, so a reader
 * (a dev server, a type checker) never sees half of it, nor does a write cut
 * short leave half behind.
 *
 * **Example** (Writing a module only when it changes)
 *
 * ```ts import.meta.vitest
 * import { Effect, FileSystem, Schema } from "effect"
 * import { NodeCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * let file = ""
 * const disk = FileSystem.layerNoop({
 *   readFileString: () => Effect.succeed(file),
 *   writeFileString: (_, text) => Effect.sync(() => { file = text }),
 *   rename: () => Effect.void
 * })
 * const sync = NodeCodegen.sync("nodes.ts", specs, { comfyui: "0.46.4" }).pipe(Effect.provide(disk))
 *
 * Effect.runSync(sync) // => true
 * Effect.runSync(sync) // => false
 * ```
 *
 * @since 0.0.4
 * @category files
 */
export const sync = Effect.fnUntraced(function* (
  path: string,
  specs: Readonly<Record<string, NodeSpec>>,
  options?: Options
): Effect.fn.Return<boolean, PlatformError.PlatformError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const { source } = generate(specs, options)
  const current = yield* Effect.catchReason(
    Effect.asSome(fs.readFileString(path)),
    "PlatformError",
    "NotFound",
    () => Effect.succeedNone
  )
  if (Option.contains(current, source)) {
    return false
  }
  // Renaming over a symbolic link would replace the link, not the file it names.
  const target = yield* Effect.catchReason(fs.realPath(path), "PlatformError", "NotFound", () => Effect.succeed(path))
  const written = `${target}.${yield* Random.nextIntBetween(0, 2 ** 32)}.tmp`
  yield* Effect.andThen(fs.writeFileString(written, source), fs.rename(written, target)).pipe(
    Effect.onError(() => Effect.ignore(fs.remove(written, { force: true })))
  )
  return true
})

/**
 * Fails when the module at `path` no longer matches `specs`: with
 * `Outdated`, naming the classes that changed, are new or are gone, or with
 * `Unreadable` when it holds no hashes `recordedHashes` can read. It compares
 * the hashes the file records with those `generate` writes now, so a
 * formatter's changes, the `Graph` import and the ComfyUI version recorded
 * are not compared.
 *
 * **Example** (Checking a module against the classes it was written from)
 *
 * ```ts import.meta.vitest
 * import { Effect, FileSystem, Record, Schema } from "effect"
 * import { NodeCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const written = NodeCodegen.generate(specs).source
 * const disk = FileSystem.layerNoop({ readFileString: () => Effect.succeed(written) })
 * const check = (now: typeof specs) => NodeCodegen.check("nodes.ts", now).pipe(Effect.provide(disk))
 *
 * Effect.runSync(check(specs)) // => undefined
 * Effect.runSync(Effect.flip(check(Record.remove(specs, "SaveImage")))).message // => "nodes.ts is out of date (gone from the server: SaveImage); generate it again"
 * ```
 *
 * @since 0.0.4
 * @category files
 */
export const check = Effect.fnUntraced(function* (
  path: string,
  specs: Readonly<Record<string, NodeSpec>>
): Effect.fn.Return<void, Outdated | Unreadable | PlatformError.PlatformError, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem
  const recorded = recordedHashes(yield* fs.readFileString(path))
  // Comparing a file whose hashes cannot be read would call every class new.
  if (Option.isNone(recorded)) {
    return yield* new Unreadable({ file: path })
  }
  const changes = drift(recorded.value, generate(specs).hashes)
  return yield* isUpToDate(changes) ? Effect.void : Effect.fail(new Outdated({ file: path, ...changes }))
})
