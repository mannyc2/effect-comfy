/**
 * Writes a workflow in ComfyUI's API format as a TypeScript module that
 * builds it with `Graph`, against the node module `comfy codegen` writes
 * (`NodeCodegen`): what `comfy to-ts` prints, so a workflow made in the
 * editor can be changed and given parameters in code.
 *
 * Each node is one statement, after the nodes it reads from and otherwise in
 * the workflow's order: `graph.add(Nodes.KSampler, { ... })`, whose inputs
 * the compiler checks against the class. A link reads its source's output by
 * the name the source's handle gives it (`checkpoint.MODEL`), or the source
 * itself when it has one output. A value is a literal; a list, which the
 * workflow holds as `{ "__value__": [...] }`, is written as the list, as
 * `Graph.build` takes it. ComfyUI's V3 dynamic inputs are written the way
 * `Graph` takes them: an Autogrow's copies as a list (or, when it names them
 * from a list, by name), a DynamicCombo's option as an object of its key
 * holding the inputs it adds, or the key alone, and a DynamicGroup's rows as
 * a list of objects. A node whose title is not its class's keeps it.
 *
 * The module builds the same workflow, up to the nodes' ids, which
 * `Graph.build` numbers from 1 in the order of the statements: the same
 * classes, inputs and titles. A node is written with `add` only when `add`
 * takes and sends exactly what the node holds. Otherwise it is written with
 * `graph.node("Class", { ... })`, which checks nothing, under a comment saying
 * why (`Generated.unchecked` lists them): a class the specs lack, an input the
 * class does not declare, a value or link its type does not take, a required
 * input left out, and, since `add` sends an input's default when it is left
 * out, an input with a default the node leaves out, unless `omitDefaults` is
 * set. A node's other keys (`_meta` besides its title) are not kept, and a
 * node without a title gets its class's.
 *
 * The module exports what `Graph.buildWith` returns: the workflow, and its
 * output nodes by name (`outputs`), whose ids `Graph.nodeId` gives, to find
 * a run's results. An output node is one its class says is (`SaveImage`,
 * `PreviewImage`), or a node of a class the specs lack that no node reads.
 * A constant is named after the node's title when it has its own, else its
 * class, in camelCase, cut to 40 characters and numbered when taken. A
 * class whose name is no identifier is read by the name the node module
 * exports it under (`Nodes["Image Save|pysssss"]`). The code is laid out the
 * way oxfmt, with the repo's settings, would lay it out.
 *
 * A link to a node or an output the workflow lacks, a list that is not a
 * link (ComfyUI reads every list as one), and nodes that read from each other
 * in a loop are the caller's to fix: `generate` fails with every one of them.
 *
 * Everything here is pure.
 *
 * @since 0.0.4
 */
import { Array, Codegen, Data, Effect, Option, Predicate, Record, Result, Schema, String } from "effect"
import { invisible } from "../internal/invisible.ts"
import type { ApiNode } from "../workflow/ApiWorkflow.ts"
import {
  AutogrowNames,
  autogrowNames,
  type DynamicOption,
  InputSpec,
  type InputSlot,
  type NodeSpec
} from "../workflow/NodeSpec.ts"
import {
  commentText,
  declareClasses,
  declaredName,
  type Declared,
  exportsRealName,
  fieldSlots,
  isFileList,
  isOmittable,
  literal,
  isPropertyName,
  nodeSlots,
  outputNames,
  propertyKey,
  sentDefault,
  templateSlot,
  valueLiteral
} from "./internal/nodeModule.ts"

// -----------------------------------------------------------------------------
// Models
// -----------------------------------------------------------------------------

/**
 * @since 0.0.4
 * @category models
 */
export interface Options {
  /** Where the module imports `Graph` from. Defaults to `effect-comfy/graph`. */
  readonly importFrom?: string | undefined
  /**
   * Where the module imports the node module `comfy codegen` wrote, as
   * `Nodes`: the path as its import names it. Defaults to `./nodes.ts`.
   */
  readonly nodesFrom?: string | undefined
  /** The name the workflow is exported under. Defaults to `workflow`. */
  readonly name?: string | undefined
  /**
   * Leaves out a value equal to the default `add` sends for it, and lets a
   * node leave out an input that has one: the code is shorter, and the
   * workflow it builds holds every default. Defaults to `false`, which keeps
   * every value, so the workflow it builds is the one given.
   */
  readonly omitDefaults?: boolean | undefined
}

/**
 * A node written with `graph.node`, whose inputs the compiler does not
 * check, and why. `node` is its id in the workflow given.
 *
 * @since 0.0.4
 * @category models
 */
export interface Unchecked {
  readonly node: string
  readonly classType: string
  readonly reason: string
}

/**
 * A generated module, and the nodes it writes without checking their inputs.
 *
 * @since 0.0.4
 * @category models
 */
export interface Generated {
  readonly source: string
  readonly unchecked: ReadonlyArray<Unchecked>
}

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * One reason a workflow cannot be written as code. `node` is the id of the
 * node whose `input` is at fault.
 *
 * - `MissingNode`: the input links to `source`, which the workflow lacks.
 * - `MissingOutput`: the input links to output `slot` of `source`, whose
 *   class (`classType`) has only `outputs` of them.
 * - `NotALink`: the input holds a list that is not a link, `[node, slot]`.
 *   ComfyUI reads every list as a link; a list value is sent as
 *   `{ "__value__": [...] }`.
 * - `Loop`: `nodes` read from each other in a loop, so none can come first.
 *
 * @since 0.0.4
 * @category errors
 */
export const Problem = Schema.TaggedUnion({
  MissingNode: { node: Schema.String, input: Schema.String, source: Schema.String },
  MissingOutput: {
    node: Schema.String,
    input: Schema.String,
    source: Schema.String,
    classType: Schema.String,
    slot: Schema.Int,
    outputs: Schema.Int
  },
  NotALink: { node: Schema.String, input: Schema.String },
  Loop: { nodes: Schema.NonEmptyArray(Schema.String) }
})

/**
 * @since 0.0.4
 * @category errors
 */
export type Problem = typeof Problem.Type

/**
 * What is wrong, and what to do about it.
 *
 * **Example** (Explaining a link to a node the workflow lacks)
 *
 * ```ts import.meta.vitest
 * import { GraphCodegen } from "effect-comfy/graph"
 *
 * const problem = GraphCodegen.Problem.cases.MissingNode.make({ node: "3", input: "model", source: "4" })
 *
 * GraphCodegen.describeProblem(problem) // => "Node 3's model links to node 4, which the workflow does not have. Link it to a node it has."
 * ```
 *
 * @since 0.0.4
 * @category errors
 */
export const describeProblem: (problem: Problem) => string = Problem.match({
  MissingNode: ({ input, node, source }) =>
    `Node ${node}'s ${input} links to node ${source}, which the workflow does not have. Link it to a node it has.`,
  MissingOutput: ({ classType, input, node, outputs, slot, source }) =>
    `Node ${node}'s ${input} links to output ${slot} of node ${source}, but ${classType} has ${outputs} output${outputs === 1 ? "" : "s"}, numbered from 0.`,
  NotALink: ({ input, node }) =>
    `Node ${node}'s ${input} holds a list that is not a link ([node, output]). ComfyUI reads every list as a link; send a list value as { "__value__": [...] }.`,
  Loop: ({ nodes }) =>
    nodes.length === 1
      ? `Node ${nodes[0]} reads from itself, which ComfyUI cannot run. Break the loop.`
      : `Nodes ${Array.join(nodes, ", ")} read from each other in a loop, which ComfyUI cannot run. Break the loop.`
})

/**
 * A workflow cannot be written as code. `problems` lists every reason, so
 * they can all be fixed in one pass.
 *
 * @since 0.0.4
 * @category errors
 */
export class InvalidWorkflow extends Schema.TaggedError<InvalidWorkflow, { readonly brand: unique symbol }>()(
  "InvalidWorkflow",
  { problems: Schema.NonEmptyArray(Problem) }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    return Array.join(
      Array.map(this.problems, (problem) => describeProblem(problem)),
      "\n"
    )
  }
}

// -----------------------------------------------------------------------------
// Links and order
// -----------------------------------------------------------------------------

type Link = readonly [source: string, slot: number]

const decodeLink = Schema.decodeUnknownOption(
  Schema.Tuple([Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))])
)

// A value ComfyUI reads as a link: a list, of a node's id and an output slot
// when it is a good one.
const linkIn = (value: unknown): Option.Option<Option.Option<Link>> =>
  Array.isArray(value) ? Option.some(decodeLink(value)) : Option.none()

// The links of a node, by input, that are good ones.
const linksOf = (node: ApiNode): ReadonlyArray<readonly [input: string, link: Link]> =>
  Array.filterMap(Record.toEntries(node.inputs), ([input, value]) =>
    Result.fromOption(
      Option.map(Option.flatten(linkIn(value)), (link) => [input, link] as const),
      () => undefined
    )
  )

const linkProblems = (
  workflow: Readonly<Record<string, ApiNode>>,
  specs: Readonly<Record<string, NodeSpec>>
): ReadonlyArray<Problem> =>
  Array.flatMap(Record.toEntries(workflow), ([id, node]) =>
    Array.flatMap(Record.toEntries(node.inputs), ([input, value]): ReadonlyArray<Problem> =>
      Option.match(linkIn(value), {
        onNone: () => [],
        onSome: (link) =>
          Option.match(link, {
            onNone: () => [Problem.cases.NotALink.make({ node: id, input })],
            onSome: ([source, slot]) =>
              Option.match(Record.get(workflow, source), {
                onNone: () => [Problem.cases.MissingNode.make({ node: id, input, source })],
                onSome: (from) =>
                  Option.match(Record.get(specs, from.class_type), {
                    onNone: () => [],
                    onSome: (spec) =>
                      slot < spec.outputs.length
                        ? []
                        : [
                            Problem.cases.MissingOutput.make({
                              node: id,
                              input,
                              source,
                              classType: spec.classType,
                              slot,
                              outputs: spec.outputs.length
                            })
                          ]
                  })
              })
          })
      })
    )
  )

// The nodes in an order where each comes after the nodes it reads from,
// taking the first in the workflow's order that can come next, and the nodes
// that cannot be placed, which read from a loop or are in one.
const ordered = (
  ids: ReadonlyArray<string>,
  sources: ReadonlyMap<string, ReadonlyArray<string>>
): { readonly order: ReadonlyArray<string>; readonly stuck: ReadonlyArray<string> } => {
  const placed = new Set<string>()
  const order: Array<string> = []
  const ready = (id: string) => !placed.has(id) && Array.every(sources.get(id) ?? [], (from) => placed.has(from))
  const next = () => Array.findFirst(ids, (id) => ready(id))
  for (let found = next(); Option.isSome(found); found = next()) {
    placed.add(found.value)
    order.push(found.value)
  }
  return { order, stuck: Array.filter(ids, (id) => !placed.has(id)) }
}

// The loops among `stuck`, each once, in the workflow's order: the nodes that
// reach each other through what they read.
const loops = (
  stuck: ReadonlyArray<string>,
  sources: ReadonlyMap<string, ReadonlyArray<string>>
): ReadonlyArray<Array.NonEmptyReadonlyArray<string>> => {
  const reach = (from: string): ReadonlySet<string> => {
    const seen = new Set<string>()
    let frontier = sources.get(from) ?? []
    while (Array.isReadonlyArrayNonEmpty(frontier)) {
      const fresh = Array.filter(Array.dedupe(frontier), (id) => !seen.has(id))
      Array.forEach(fresh, (id) => seen.add(id))
      frontier = Array.flatMap(fresh, (id) => sources.get(id) ?? [])
    }
    return seen
  }
  const reaches = new Map(Array.map(stuck, (id) => [id, reach(id)] as const))
  const reachesFrom = (from: string, to: string) => reaches.get(from)?.has(to) === true
  const grouped = new Set<string>()
  return Array.filterMap(stuck, (id) => {
    if (grouped.has(id) || !reachesFrom(id, id)) {
      return Result.failVoid
    }
    const loop = Array.filter(stuck, (other) => other === id || (reachesFrom(id, other) && reachesFrom(other, id)))
    Array.forEach(loop, (member) => grouped.add(member))
    return Result.fromOption(
      Array.match(loop, { onEmpty: () => Option.none(), onNonEmpty: (some) => Option.some(some) }),
      () => undefined
    )
  })
}

// -----------------------------------------------------------------------------
// Names
// -----------------------------------------------------------------------------

// A run of letters, digits and marks: what a name is made of.
const word = /(?:(?!_)\p{ID_Continue})+/gu

// A word with the capitals it starts with lowered, as camelCase starts:
// `KSampler` is `kSampler`, `CLIPTextEncode` `clipTextEncode`, `VAE` `vae`,
// `SD3` `sd3`. Of several capitals before a small letter, the last starts the
// next word.
const lowerHead = (text: string): string => {
  const head = /^\p{Lu}+/u.exec(text)?.[0] ?? ""
  const keepsLast = head.length > 1 && /^\p{Ll}/u.test(String.slice(text, head.length))
  const lowered = keepsLast ? head.length - 1 : head.length
  return `${String.toLowerCase(String.slice(text, 0, lowered))}${String.slice(text, lowered)}`
}

const upperFirst = (text: string): string => `${String.toUpperCase(String.slice(text, 0, 1))}${String.slice(text, 1)}`

// The most characters a name is made of: a title can be a sentence.
const longest = 40

// Text as a camelCase name, from its words: `Load Checkpoint` is
// `loadCheckpoint`, `Image Save|pysssss` `imageSavePysssss`. Characters that
// are not letters or digits separate words, invisible ones too, and a name
// that would start with a digit starts with `_`. Only the words that fit in
// `longest` characters are kept, or the start of the first. Empty when it has
// no words.
const camelCase = (text: string): string => {
  const visible = String.replaceAll(String.toWellFormed(text), invisible, " ")
  const words = Array.map(Array.fromIterable(String.matchAll(visible, word)), ([found], index) =>
    index === 0 ? lowerHead(found) : upperFirst(found)
  )
  const kept = Array.reduce(words, { name: "", full: false }, ({ full, name }, each) =>
    full || (name !== "" && name.length + each.length > longest)
      ? { name, full: true }
      : { name: `${name}${each}`, full: false }
  )
  const joined = Array.join(Array.take(Array.fromIterable(kept.name), longest), "")
  return joined === "" || /^[$_\p{ID_Start}]/u.test(joined) ? joined : `_${joined}`
}

// Whether a name is free: not taken, and an identifier Codegen does not
// reserve (`delete`, `string`).
const isFree = (name: string, taken: ReadonlySet<string>): boolean =>
  !taken.has(name) && new Codegen.Module().declare(name).name === name

// `base`, or `base2`, `base3`, ... (`base_2` after a digit) when it is taken.
const freeName = (base: string, taken: ReadonlySet<string>): string => {
  const numbered = (n: number) => (/\p{N}$/u.test(base) ? `${base}_${n}` : `${base}${n}`)
  let name = base
  for (let n = 2; !isFree(name, taken); n++) {
    name = numbered(n)
  }
  return name
}

// -----------------------------------------------------------------------------
// Layout
// -----------------------------------------------------------------------------

// Code is laid out as oxfmt lays it out (Prettier's rules, 120 columns, as
// this repository sets it up), so formatting the module changes nothing: a
// list or an object on one line when it fits, else an item a line, numbers
// filling lines; a value that does not fit after its key on a line of its own,
// unless the key is short or the value a boolean or a number; and a list of
// several objects, or of several lists, of more than one item each, broken
// whether it fits or not.

// A piece of code the formatter does not break: a string, a number, a name.
// A boolean, and a number that is not negative, stays after its key on a line
// too long.
interface Atom {
  readonly _tag: "Atom"
  readonly text: string
  readonly kind: "number" | "boolean" | "other"
}

interface List {
  readonly _tag: "List"
  readonly items: ReadonlyArray<Layout>
}

interface Entries {
  readonly _tag: "Entries"
  readonly entries: ReadonlyArray<Entry>
}

type Layout = Atom | List | Entries

const Layout = Data.taggedEnum<Layout>()

// A property, by its name as the object holds it.
interface Entry {
  readonly name: string
  readonly value: Layout
}

const atom = (text: string, kind: Atom["kind"] = "other"): Atom => Layout.Atom({ text, kind })
const list = (items: ReadonlyArray<Layout>): List => Layout.List({ items })
const entries = (properties: ReadonlyArray<Entry>): Entries => Layout.Entries({ entries: properties })
const entry = (name: string, value: Layout): Entry => ({ name, value })

// A string as the formatter quotes it: in double quotes, unless it holds more
// double quotes than single ones. In the JSON `literal` writes, every `\"` is
// a quote, since a quote is always escaped, and no `'` is.
const stringCode = (text: string): string => {
  const json = literal(text)
  const count = (quote: string) => String.split(text, quote).length - 1
  if (count('"') <= count("'")) {
    return json
  }
  const content = String.replaceAll(String.replaceAll(String.slice(json, 1, -1), "'", "\\'"), '\\"', '"')
  return `'${content}'`
}

const stringAtom = (text: string): Atom => atom(stringCode(text))

// `object.name`, or `object["name"]` when `name` cannot follow a `.`.
const memberCode = (name: string): string => (isPropertyName(name) ? `.${name}` : `[${stringCode(name)}]`)

// A property's name, quoted as the formatter quotes it.
const keyCode = (name: string): string => {
  const key = propertyKey(name)
  return String.startsWith(key, '"') ? stringCode(name) : String.startsWith(key, "[") ? `[${stringCode(name)}]` : key
}

// The values written bare that are not variables: a property `null: null`
// cannot be written `{ null }`.
const keywords: ReadonlyArray<string> = ["true", "false", "null", "undefined"]

// Whether a property is written as its name alone, `{ loader }`: its value is
// a variable of that name. A quoted key can equal a string's code
// (`"a-b": "a-b"`), and `{ "a-b" }` is no property.
const isShorthand = ({ name, value }: Entry): boolean =>
  isPropertyName(name) && Layout.$is("Atom")(value) && value.text === name && !Array.contains(keywords, value.text)

// Characters two columns wide, as the formatter counts them: East Asian wide
// and full-width ones, and emoji. Marks that combine with the character before
// them take none.
const wide =
  /[\p{Emoji_Presentation}\u{1100}-\u{115F}\u{2329}\u{232A}\u{2E80}-\u{303E}\u{3041}-\u{33FF}\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{A000}-\u{A4CF}\u{A960}-\u{A97F}\u{AC00}-\u{D7A3}\u{F900}-\u{FAFF}\u{FE10}-\u{FE19}\u{FE30}-\u{FE6F}\u{FF00}-\u{FF60}\u{FFE0}-\u{FFE6}\u{16FE0}-\u{18DFF}\u{1AFF0}-\u{1B2FF}\u{1F200}-\u{1F2FF}\u{20000}-\u{3FFFD}]/u
const combining = /[\p{Mn}\p{Me}]/u

const textWidth = (text: string): number =>
  Array.reduce(Array.fromIterable(text), 0, (sum, char) =>
    combining.test(char) ? sum : sum + (wide.test(char) ? 2 : 1)
  )

const width = 120

const spaces = (count: number): string => String.repeat(" ", count)

const flat = (layout: Layout): string =>
  Layout.$match(layout, {
    Atom: ({ text }) => text,
    List: ({ items }) =>
      `[${Array.join(
        Array.map(items, (item) => flat(item)),
        ", "
      )}]`,
    Entries: ({ entries: properties }) =>
      Array.isReadonlyArrayNonEmpty(properties)
        ? `{ ${Array.join(
            Array.map(properties, (each) => flatEntry(each)),
            ", "
          )} }`
        : "{}"
  })

const flatEntry = (each: Entry): string =>
  isShorthand(each) ? keyCode(each.name) : `${keyCode(each.name)}: ${flat(each.value)}`

// What the formatter cannot break: an atom, an empty list or object.
const isUnbreakable = (layout: Layout): boolean =>
  Layout.$match(layout, {
    Atom: () => true,
    List: ({ items }) => !Array.isReadonlyArrayNonEmpty(items),
    Entries: ({ entries: properties }) => !Array.isReadonlyArrayNonEmpty(properties)
  })

const isList = (layout: Layout): layout is List => Layout.$is("List")(layout)
const isEntries = (layout: Layout): layout is Entries => Layout.$is("Entries")(layout)

// Whether the formatter breaks a layout wherever it stands: it holds a list of
// several objects, or of several lists, of more than one item each.
const alwaysBreaks = (layout: Layout): boolean =>
  Layout.$match(layout, {
    Atom: () => false,
    List: ({ items }) =>
      (items.length > 1 &&
        (Array.every(items, (item) => isList(item) && item.items.length > 1) ||
          Array.every(items, (item) => isEntries(item) && item.entries.length > 1))) ||
      Array.some(items, (item) => alwaysBreaks(item)),
    Entries: ({ entries: properties }) => Array.some(properties, (each) => alwaysBreaks(each.value))
  })

// A list of numbers, which the formatter fills lines with.
const isNumbers = (items: ReadonlyArray<Layout>): boolean =>
  items.length > 1 && Array.every(items, (item) => Layout.$is("Atom")(item) && item.kind === "number")

// A layout starting at `column`, on a line indented by `indent`, followed on
// its last line by `after` columns (a comma, a parenthesis).
const render = (layout: Layout, column: number, indent: number, after: number): string => {
  const line = flat(layout)
  return Layout.$is("Atom")(layout) ||
    isUnbreakable(layout) ||
    (!alwaysBreaks(layout) && column + textWidth(line) + after <= width)
    ? line
    : broken(layout, indent)
}

// A list or an object an item a line, indented by `indent`.
const broken = (layout: List | Entries, indent: number): string => {
  const inner = indent + 2
  const lines = isEntries(layout)
    ? Array.map(
        layout.entries,
        (each, index) => `${spaces(inner)}${renderEntry(each, inner, index < layout.entries.length - 1 ? 1 : 0)}`
      )
    : isNumbers(layout.items)
      ? [`${spaces(inner)}${filled(layout.items, inner)}`]
      : Array.map(
          layout.items,
          (item, index) => `${spaces(inner)}${render(item, inner, inner, index < layout.items.length - 1 ? 1 : 0)}`
        )
  const [open, close] = isEntries(layout) ? ["{", "}"] : ["[", "]"]
  return `${open}\n${Array.join(lines, ",\n")}\n${spaces(indent)}${close}`
}

// Numbers as many to a line as fit, each but the last followed by a comma.
const filled = (items: ReadonlyArray<Layout>, indent: number): string => {
  const texts = Array.map(items, (item, index) => `${flat(item)}${index < items.length - 1 ? "," : ""}`)
  let column = indent
  let text = ""
  for (const [index, each] of texts.entries()) {
    if (index > 0) {
      const previous = texts[index - 1] ?? ""
      const fits = column + textWidth(previous) + 1 + textWidth(each) <= width
      text += fits ? " " : `\n${spaces(indent)}`
      column = fits ? column + textWidth(previous) + 1 : indent
    }
    text += each
  }
  return text
}

// A property on a line indented by `indent`. A value the formatter cannot
// break goes on a line of its own when it does not fit after its key, unless
// the key is shorter than 5 columns or the value a boolean or a number that
// is not negative; a list or an object starts after its key.
const renderEntry = (each: Entry, indent: number, after: number): string => {
  const key = keyCode(each.name)
  if (isShorthand(each)) {
    return key
  }
  const { value } = each
  const head = `${key}: `
  const start = indent + textWidth(head)
  if (isUnbreakable(value) || start + 1 > width) {
    const line = flat(value)
    const stays =
      Layout.$is("Atom")(value) &&
      (value.kind === "boolean" || (value.kind === "number" && !String.startsWith(line, "-")))
    return start + textWidth(line) + after <= width || textWidth(key) < 5 || stays
      ? `${head}${line}`
      : `${key}:\n${spaces(indent + 2)}${render(value, indent + 2, indent + 2, after)}`
  }
  return `${head}${render(value, start, indent, after)}`
}

// -----------------------------------------------------------------------------
// Values
// -----------------------------------------------------------------------------

const decodeList = Schema.decodeUnknownOption(Schema.Struct({ __value__: Schema.Array(Schema.Unknown) }))

// A list as a workflow holds one, `{ "__value__": [...] }`, and nothing else.
const listIn = (value: unknown): Option.Option<ReadonlyArray<unknown>> =>
  Predicate.isObject(value) && Record.size(value) === 1
    ? Option.map(decodeList(value), ({ __value__: items }) => items)
    : Option.none()

// JSON as a literal. A value JSON cannot hold, which no workflow sent to
// ComfyUI has, is written as `undefined`, which `build` leaves out as JSON
// would.
const jsonLayout = (value: unknown): Layout =>
  Predicate.isString(value)
    ? stringAtom(value)
    : Predicate.isNumber(value)
      ? atom(valueLiteral(value), "number")
      : Predicate.isBoolean(value)
        ? atom(valueLiteral(value), "boolean")
        : value === null
          ? atom("null")
          : Array.isArray(value)
            ? list(Array.map(value, (item) => jsonLayout(item)))
            : Predicate.isObject(value)
              ? entries(Array.map(Record.toEntries(value), ([key, item]) => entry(key, jsonLayout(item))))
              : atom("undefined")

// An input's value as a literal: a list as the list, since `build` sends it
// as a workflow holds it.
const valueLayout = (value: unknown): Layout =>
  Option.match(listIn(value), { onNone: () => jsonLayout(value), onSome: (found) => jsonLayout(found) })

// A value as a reason shows it, cut short.
const shown = (value: unknown): string => {
  const text = flat(valueLayout(value))
  return text.length > 40 ? `${String.slice(text, 0, 37)}...` : text
}

// -----------------------------------------------------------------------------
// Reading a node's inputs as its class takes them
// -----------------------------------------------------------------------------

// What a link into an input reads: the code for it, and the type of output it
// is, or `None` for an output of a node written with `graph.node`, which
// links to any input.
interface Source {
  readonly code: string
  readonly type: Option.Option<string>
}

// What an input holds as code: a link as its source's output, a value as a
// literal.
const inputLayout = (value: unknown, source: (link: Link) => Source): Layout =>
  Option.match(Option.flatten(linkIn(value)), {
    onNone: () => valueLayout(value),
    onSome: (link) => atom(source(link).code)
  })

interface Reading {
  readonly classType: string
  readonly inputs: Readonly<Record<string, unknown>>
  readonly source: (link: Link) => Source
  readonly omitDefaults: boolean
}

// The properties written for some inputs, and the workflow's keys they read.
interface Read {
  readonly properties: ReadonlyArray<Entry>
  readonly used: ReadonlyArray<string>
}

const nothing: Read = { properties: [], used: [] }

const quoted = (key: string): string => literal(key)

// The output types a link into an input may have, as `Graph` types it: a
// value input takes an output of its own type, and `*` stands for any.
const linkTypes = (spec: InputSpec): ReadonlyArray<string> =>
  InputSpec.match(spec, {
    Link: ({ types }) => types,
    Int: () => ["INT"],
    Float: () => ["FLOAT"],
    String: () => ["STRING"],
    Boolean: () => ["BOOLEAN"],
    Combo: () => ["COMBO"],
    Opaque: () => ["*"],
    Dynamic: () => ["*"],
    // A DynamicCombo matches a link against no option, so it takes none.
    DynamicCombo: () => [],
    DynamicGroup: () => [],
    Autogrow: () => []
  })

// Whether an input takes a link from `source`: an output of type `*`, or of
// a node written with `graph.node`, links to any input that takes a link.
const takesLink = (spec: InputSpec, source: Source): boolean => {
  const types = linkTypes(spec)
  return (
    Array.isReadonlyArrayNonEmpty(types) &&
    (Array.contains(types, "*") ||
      Option.match(source.type, { onNone: () => true, onSome: (type) => type === "*" || Array.contains(types, type) }))
  )
}

// Whether an input's type takes a value, as the generated class types it: a
// server file any string, a fixed choice list one of its choices (and so no
// list of them).
const takesValue = (spec: InputSpec, value: unknown): boolean =>
  InputSpec.match(spec, {
    Int: () => Predicate.isNumber(value),
    Float: () => Predicate.isNumber(value),
    String: () => Predicate.isString(value),
    Boolean: () => Predicate.isBoolean(value),
    Combo: (combo) =>
      isFileList(combo) ? Predicate.isString(value) : Array.some(combo.options, (choice) => choice === value),
    Opaque: () => true,
    Dynamic: () => true,
    Link: () => false,
    DynamicCombo: () => false,
    DynamicGroup: () => false,
    Autogrow: () => false
  })

const typesText = (types: ReadonlyArray<string>): string => Array.join(types, " or ")

// The code for what `key` holds when the input's type takes it.
const given = (spec: InputSpec, key: string, value: unknown, reading: Reading): Result.Result<Layout, string> =>
  Option.match(Option.flatten(linkIn(value)), {
    onSome: (link) => {
      const source = reading.source(link)
      return takesLink(spec, source)
        ? Result.succeed(atom(source.code))
        : Result.fail(
            Option.match(source.type, {
              onNone: () => `${quoted(key)} takes no link`,
              onSome: (type) => `${quoted(key)} takes ${typesText(linkTypes(spec))}, and its link gives ${type}`
            })
          )
    },
    onNone: () =>
      takesValue(spec, value)
        ? Result.succeed(valueLayout(value))
        : Result.fail(`${reading.classType} does not take ${shown(value)} for ${quoted(key)}`)
  })

// An input the workflow leaves out: fine when `add` sends nothing for it, or
// when its default may be added.
const leftOut = (slot: InputSlot, key: string, reading: Reading): Result.Result<Read, string> => {
  const sent = sentDefault(slot)
  if (sent !== undefined) {
    return reading.omitDefaults
      ? Result.succeed(nothing)
      : Result.fail(`the workflow leaves out ${quoted(key)}, which graph.add would send as ${valueLiteral(sent)}`)
  }
  return isOmittable(slot)
    ? Result.succeed(nothing)
    : Result.fail(`the workflow leaves out ${quoted(key)}, which ${reading.classType} needs`)
}

const readValue = (slot: InputSlot, key: string, reading: Reading): Result.Result<Read, string> =>
  Option.match(Record.get(reading.inputs, key), {
    onNone: () => leftOut(slot, key, reading),
    onSome: (value) =>
      Result.map(given(slot.spec, key, value, reading), (layout): Read =>
        reading.omitDefaults && value === sentDefault(slot)
          ? { properties: [], used: [key] }
          : { properties: [entry(slot.name, layout)], used: [key] }
      )
  })

// A DynamicCombo: its option, as an object of its key holding the inputs it
// adds, or the key alone when it adds none.
const readOption = (
  slot: InputSlot,
  key: string,
  options: ReadonlyArray<DynamicOption>,
  reading: Reading
): Result.Result<Read, string> =>
  Option.match(Record.get(reading.inputs, key), {
    onNone: () =>
      isOmittable(slot)
        ? Result.succeed(nothing)
        : Result.fail(`the workflow leaves out ${quoted(key)}, which ${reading.classType} needs`),
    onSome: (value) =>
      Option.isSome(linkIn(value))
        ? Result.fail(`${quoted(key)} is linked, and a DynamicCombo takes no link`)
        : Option.match(
            Array.findFirst(options, (option) => option.key === value),
            {
              onNone: () => Result.fail(`${quoted(key)} holds ${shown(value)}, which is not one of its options`),
              onSome: (option) =>
                Result.map(readInputs(fieldSlots(option), `${key}.`, reading), (branch): Read => ({
                  properties: [
                    entry(
                      slot.name,
                      Array.isReadonlyArrayNonEmpty(branch.properties)
                        ? entries([entry(option.key, entries(branch.properties))])
                        : stringAtom(option.key)
                    )
                  ],
                  used: [key, ...branch.used]
                }))
            }
          )
  })

// An Autogrow: its copies, as a list when they are numbered and by name when
// they are named from a list. Copies get no default, so any may be left out.
const readCopies = (
  slot: InputSlot,
  key: string,
  grow: Extract<InputSpec, { readonly _tag: "Autogrow" }>,
  reading: Reading
): Result.Result<Read, string> => {
  const template = templateSlot(grow)
  const present = Array.filterMap(autogrowNames(grow.names), (name, index) =>
    Result.fromOption(
      Option.map(
        Record.get(reading.inputs, `${key}.${name}`),
        (value) => ({ name, index, key: `${key}.${name}`, value }) as const
      ),
      () => undefined
    )
  )
  return Result.map(
    Result.all(Array.map(present, (copy) => given(template.spec, copy.key, copy.value, reading))),
    (layouts): Read => {
      const used = Array.map(present, (copy) => copy.key)
      if (!Array.isReadonlyArrayNonEmpty(present)) {
        return isOmittable(slot)
          ? nothing
          : { properties: [entry(slot.name, byName(grow.names) ? entries([]) : list([]))], used }
      }
      const value = byName(grow.names)
        ? entries(Array.zipWith(present, layouts, (copy, layout) => entry(copy.name, layout)))
        : copyList(present, layouts)
      return { properties: [entry(slot.name, value)], used }
    }
  )
}

const byName = (names: AutogrowNames): boolean => AutogrowNames.guards.Names(names)

// Numbered copies as a list, `undefined` where one is left out.
const copyList = (present: ReadonlyArray<{ readonly index: number }>, layouts: ReadonlyArray<Layout>): List => {
  const last = Array.reduce(present, -1, (most, copy) => Math.max(most, copy.index))
  const at = new Map(Array.zipWith(present, layouts, (copy, layout) => [copy.index, layout] as const))
  return list(Array.makeBy(last + 1, (index) => at.get(index) ?? atom("undefined")))
}

// A row index as `Graph.build` writes it: a whole number in decimal, below
// the most rows the group takes.
const rowIndex = (text: string, max: number): Option.Option<number> =>
  /^(?:0|[1-9][0-9]*)$/.test(text) && Number(text) < max ? Option.some(Number(text)) : Option.none()

// A DynamicGroup: its rows, from the first to the last the workflow has, as
// a list of objects.
const readRows = (
  slot: InputSlot,
  key: string,
  group: Extract<InputSpec, { readonly _tag: "DynamicGroup" }>,
  reading: Reading
): Result.Result<Read, string> => {
  const rows = Array.filterMap(Record.keys(reading.inputs), (input) =>
    Result.fromOption(
      Option.flatMap(String.startsWith(input, `${key}.`) ? Option.some(input) : Option.none(), (row) =>
        Option.flatMap(Array.head(String.split(String.slice(row, key.length + 1), ".")), (index) =>
          rowIndex(index, group.max)
        )
      ),
      () => undefined
    )
  )
  const last = Array.reduce(rows, -1, (most, row) => Math.max(most, row))
  if (last < 0) {
    return Result.succeed(isOmittable(slot) ? nothing : { properties: [entry(slot.name, list([]))], used: [] })
  }
  return Result.map(
    Result.all(Array.makeBy(last + 1, (row) => readInputs(fieldSlots(group), `${key}.${row}.`, reading))),
    (read): Read => ({
      properties: [entry(slot.name, list(Array.map(read, (row) => entries(row.properties))))],
      used: Array.flatMap(read, (row) => row.used)
    })
  )
}

// A dynamic input `build` cannot check: the dotted names under it, as they are.
const readDotted = (slot: InputSlot, key: string, reading: Reading): Read => {
  const keys = Array.filter(Record.keys(reading.inputs), (input) => String.startsWith(input, `${key}.`))
  return {
    properties: Array.filterMap(keys, (input) =>
      Result.fromOption(
        Option.map(Record.get(reading.inputs, input), (value) =>
          entry(
            `${slot.name}${String.slice(input, key.length)}`,
            inputLayout(value, (link) => reading.source(link))
          )
        ),
        () => undefined
      )
    ),
    used: keys
  }
}

const readSlot = (slot: InputSlot, prefix: string, reading: Reading): Result.Result<Read, string> => {
  const key = `${prefix}${slot.name}`
  return InputSpec.match(slot.spec, {
    DynamicCombo: ({ options }) => readOption(slot, key, options, reading),
    Autogrow: (grow) => readCopies(slot, key, grow, reading),
    DynamicGroup: (group) => readRows(slot, key, group, reading),
    Dynamic: () => Result.succeed(readDotted(slot, key, reading)),
    Link: () => readValue(slot, key, reading),
    Int: () => readValue(slot, key, reading),
    Float: () => readValue(slot, key, reading),
    String: () => readValue(slot, key, reading),
    Boolean: () => readValue(slot, key, reading),
    Combo: () => readValue(slot, key, reading),
    Opaque: () => readValue(slot, key, reading)
  })
}

// Inputs named under `prefix` (`format.`, `loras.0.`, or none for a node's
// own), in the class's order.
const readInputs = (slots: ReadonlyArray<InputSlot>, prefix: string, reading: Reading): Result.Result<Read, string> =>
  Result.map(Result.all(Array.map(slots, (slot) => readSlot(slot, prefix, reading))), (reads): Read => ({
    properties: Array.flatMap(reads, (read) => read.properties),
    used: Array.flatMap(reads, (read) => read.used)
  }))

const listed = (keys: Array.NonEmptyReadonlyArray<string>): string => {
  const quotedKeys = Array.map(keys, (key) => quoted(key))
  return quotedKeys.length === 1
    ? Array.join(quotedKeys, "")
    : `${Array.join(Array.dropRight(quotedKeys, 1), ", ")} and ${Array.join(Array.takeRight(quotedKeys, 1), "")}`
}

// A node's inputs as `add` takes them for its class, or why it cannot take
// them as they are.
const readNode = (spec: NodeSpec, reading: Reading): Result.Result<ReadonlyArray<Entry>, string> =>
  Result.flatMap(readInputs(nodeSlots(spec), "", reading), ({ properties, used }) => {
    const unread = Array.filter(Record.keys(reading.inputs), (key) => !Array.contains(used, key))
    return Array.isReadonlyArrayNonEmpty(unread)
      ? Result.fail(`the workflow gives ${listed(unread)}, which ${spec.classType} does not declare`)
      : Result.succeed(properties)
  })

// -----------------------------------------------------------------------------
// Writing
// -----------------------------------------------------------------------------

const { code, docComment } = Codegen

// One statement of the function `buildWith` runs.
interface Statement {
  readonly comment: Option.Option<string>
  readonly name: Option.Option<string>
  readonly method: "add" | "node"
  readonly head: Codegen.Fragment
  readonly properties: ReadonlyArray<Entry>
  readonly title: Option.Option<string>
}

// The lines of a statement, each but the first indented as it sits in the
// function's body, 2 spaces in, as the formatter lays out a call: on one line
// when it fits; else, with two arguments, the inputs broken after the class;
// else an argument a line, since the formatter breaks the last of several
// objects only with the others.
const statementCode = (statement: Statement): Codegen.Fragment =>
  Codegen.deferred((renderFragment) => {
    const start = `${Option.match(statement.name, { onNone: () => "", onSome: (name) => `const ${name} = ` })}graph.${statement.method}(`
    const head = atom(renderFragment(statement.head))
    const inputs = entries(statement.properties)
    const options = Option.map(statement.title, (title) => entries([entry("title", stringAtom(title))]))
    const args: ReadonlyArray<Layout> = [head, inputs, ...Option.toArray(options)]
    const comment = Option.match(statement.comment, {
      onNone: () => "",
      onSome: (text) =>
        Array.join(
          Array.map(String.split(commentText(`Not checked: ${text}.`), "\n"), (line) => `// ${line}\n  `),
          ""
        )
    })
    const oneLine = `${start}${Array.join(
      Array.map(args, (arg) => flat(arg)),
      ", "
    )})`
    if (!Array.some(args, (arg) => alwaysBreaks(arg)) && 2 + textWidth(oneLine) <= width) {
      return `${comment}${oneLine}`
    }
    const hugged = `${start}${head.text}, {`
    if (Option.isNone(options) && !isUnbreakable(inputs) && 2 + textWidth(hugged) <= width) {
      return `${comment}${start}${head.text}, ${broken(inputs, 2)})`
    }
    const lines = Array.map(args, (arg, index) => `    ${render(arg, 4, 4, index < args.length - 1 ? 1 : 0)}`)
    return `${comment}${start}\n${Array.join(lines, ",\n")}\n  )`
  })

// How the module reaches a class: by its name when it keeps it or is also
// exported under it (`Nodes.KSampler`, `Nodes["Image Save|pysssss"]`), and by
// its binding otherwise, as `NodeCodegen` writes it. Which name a class keeps
// does not depend on the other classes, so the code matches a module written
// for more classes than the workflow uses.
const access = (declared: Declared): string =>
  declared.binding.name === declared.spec.classType || exportsRealName(declared)
    ? memberCode(declared.spec.classType)
    : `.${declared.binding.name}`

// The name a node is bound to: from its title when the title is its own, else
// from its class, or `node` when neither has a letter or a digit.
const baseName = (node: ApiNode, classTitle: string): string => {
  const title = titleOf(node)
  const fromTitle = title !== undefined && title !== classTitle ? camelCase(title) : ""
  const fromClass = camelCase(node.class_type)
  return fromTitle !== "" ? fromTitle : fromClass !== "" ? fromClass : "node"
}

// The title a node holds, if any.
const titleOf = ({ _meta: meta }: ApiNode): string | undefined => meta?.title

// A node's inputs as they are, for `graph.node`, which sends them as given.
const givenAsIs = (node: ApiNode, source: (link: Link) => Source): ReadonlyArray<Entry> =>
  Array.map(Record.toEntries(node.inputs), ([key, value]) =>
    entry(
      key,
      inputLayout(value, (link) => source(link))
    )
  )

const write = (
  workflow: Readonly<Record<string, ApiNode>>,
  specs: Readonly<Record<string, NodeSpec>>,
  order: ReadonlyArray<string>,
  options: Options
): Generated => {
  const module = new Codegen.Module()
  const graphImport = Codegen.importNamed(options.importFrom ?? "effect-comfy/graph", "Graph")
  const nodesImport = Codegen.importNamespace(options.nodesFrom ?? "./nodes.ts", "Nodes")
  const workflowName = module.declare(declaredName(options.name ?? "workflow"))
  const outputsName = module.declare("outputs")
  const exported = new Map(
    Array.map(declareClasses(specs).classes, (declared) => [declared.spec.classType, declared] as const)
  )
  const nodes = Array.filterMap(order, (id) =>
    Result.fromOption(
      Option.map(Record.get(workflow, id), (node) => ({ id, node, spec: Record.get(specs, node.class_type) })),
      () => undefined
    )
  )
  const readers = new Set(Array.flatMap(nodes, ({ node }) => Array.map(linksOf(node), ([, [source]]) => source)))
  const isOutputNode = (id: string, spec: Option.Option<NodeSpec>) =>
    Option.match(spec, { onNone: () => !readers.has(id), onSome: (known) => known.outputNode })

  // Names for the nodes something reads, and for the output nodes, which the
  // function returns.
  const taken = new Set(["graph", workflowName.name, outputsName.name])
  const names = new Map<string, string>()
  for (const { id, node, spec } of nodes) {
    if (readers.has(id) || isOutputNode(id, spec)) {
      const name = freeName(
        baseName(node, Option.match(spec, { onNone: () => node.class_type, onSome: (known) => known.displayName })),
        taken
      )
      taken.add(name)
      names.set(id, name)
    }
  }

  // The nodes written with `add`, whose handles name their outputs, so far.
  const typed = new Map<string, NodeSpec>()
  const source = ([id, slot]: Link): Source => {
    const name = names.get(id) ?? id
    return Option.match(Option.fromUndefinedOr(typed.get(id)), {
      onNone: () => ({ code: `${name}.output(${slot})`, type: Option.none() }),
      onSome: (spec) => ({
        code:
          spec.outputs.length === 1
            ? name
            : `${name}${memberCode(Option.getOrElse(Array.get(outputNames(spec), slot), () => `${slot}`))}`,
        type: Option.map(Array.get(spec.outputs, slot), (output) => output.type)
      })
    })
  }

  const unchecked: Array<Unchecked> = []
  const statements: Array<Codegen.Fragment> = []
  for (const { id, node, spec } of nodes) {
    const name = Option.fromUndefinedOr(names.get(id))
    const title = Option.fromUndefinedOr(titleOf(node))
    const read = Option.match(spec, {
      onNone: () => Result.fail(`${quoted(node.class_type)} is not in the node list`),
      onSome: (known) =>
        Result.map(
          readNode(known, {
            classType: node.class_type,
            inputs: node.inputs,
            source,
            omitDefaults: options.omitDefaults === true
          }),
          (properties) => ({ spec: known, properties })
        )
    })
    if (Result.isSuccess(read)) {
      const { properties, spec: known } = read.success
      typed.set(id, known)
      const declared = Option.fromUndefinedOr(exported.get(known.classType))
      statements.push(
        statementCode({
          comment: Option.none(),
          name,
          method: "add",
          head: code`${nodesImport}${Option.match(declared, {
            onNone: () => memberCode(known.classType),
            onSome: (found) => access(found)
          })}`,
          properties,
          title: Option.filter(title, (own) => own !== known.displayName)
        })
      )
    } else {
      unchecked.push({ node: id, classType: node.class_type, reason: read.failure })
      statements.push(
        statementCode({
          comment: Option.some(read.failure),
          name,
          method: "node",
          head: stringCode(node.class_type),
          properties: givenAsIs(node, (link) => source(link)),
          title: Option.filter(title, (own) => own !== node.class_type)
        })
      )
    }
  }

  const outputs = Array.filterMap(nodes, ({ id, spec }) =>
    isOutputNode(id, spec) ? Result.fromOption(Option.fromUndefinedOr(names.get(id)), () => undefined) : Result.failVoid
  )
  const define = Array.isReadonlyArrayNonEmpty(statements)
    ? code`(graph) => {\n  ${Codegen.join(statements, "\n  ")}\n  return ${render(entries(Array.map(outputs, (output) => entry(output, atom(output)))), 9, 2, 0)}\n}`
    : "() => ({})"
  const binding = workflowName.name === "workflow" ? code`${workflowName}` : code`workflow: ${workflowName}`
  module.add(
    code`${docComment([
      `Written by \`comfy to-ts\` from a ComfyUI workflow. \`${workflowName.name}\` is the workflow`,
      `this builds, in ComfyUI's API format, and \`${outputsName.name}\` its output nodes, whose`,
      "ids `Graph.nodeId` gives."
    ])}export const { ${binding}, result: ${outputsName} } = ${graphImport}.buildWith(${define})`
  )
  return { source: module.print(), unchecked }
}

/**
 * Writes a workflow as a module that builds it with `Graph`, over the node
 * module `NodeCodegen.generate` writes for `specs`, imported as `Nodes`. A
 * class `specs` lacks is written with `graph.node`. It fails with
 * `InvalidWorkflow`, listing every problem, when a link names a node or an
 * output the workflow lacks, an input holds a list that is not a link, or
 * nodes read from each other in a loop.
 *
 * **Example** (Writing a workflow as code)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema, String } from "effect"
 * import { GraphCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const workflow = {
 *   "1": { class_type: "LoadImage", inputs: { image: "cat.png" }, _meta: { title: "Photo" } },
 *   "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "cat" }, _meta: { title: "Save Image" } }
 * }
 * const { source, unchecked } = Effect.runSync(GraphCodegen.generate(workflow, specs))
 *
 * String.includes(source, 'const photo = graph.add(Nodes.LoadImage, { image: "cat.png" }, { title: "Photo" })') // => true
 * String.includes(source, 'const saveImage = graph.add(Nodes.SaveImage, { images: photo.IMAGE, filename_prefix: "cat" })') // => true
 * String.includes(source, "return { saveImage }") // => true
 * unchecked // => []
 * ```
 *
 * **Example** (Writing a class the node list lacks by its name)
 *
 * ```ts import.meta.vitest
 * import { Effect, String } from "effect"
 * import { Graph, GraphCodegen } from "effect-comfy/graph"
 *
 * const workflow = Graph.build((graph) => {
 *   graph.node("MadeUp", { strength: 2 })
 * })
 * const { source, unchecked } = Effect.runSync(GraphCodegen.generate(workflow, {}))
 *
 * String.includes(source, 'const madeUp = graph.node("MadeUp", { strength: 2 })') // => true
 * unchecked // => [{ node: "1", classType: "MadeUp", reason: '"MadeUp" is not in the node list' }]
 * ```
 *
 * **Example** (Refusing nodes that read from each other in a loop)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { GraphCodegen } from "effect-comfy/graph"
 *
 * const workflow = {
 *   "1": { class_type: "ImageInvert", inputs: { image: ["2", 0] } },
 *   "2": { class_type: "ImageInvert", inputs: { image: ["1", 0] } }
 * }
 * const failure = Effect.runSync(Effect.flip(GraphCodegen.generate(workflow, {})))
 *
 * failure.problems // => [{ _tag: "Loop", nodes: ["1", "2"] }]
 * ```
 *
 * @since 0.0.4
 * @category writing
 */
export const generate = Effect.fnUntraced(function* (
  workflow: Readonly<Record<string, ApiNode>>,
  specs: Readonly<Record<string, NodeSpec>>,
  options: Options = {}
): Effect.fn.Return<Generated, InvalidWorkflow> {
  const sources = new Map(
    Array.map(Record.toEntries(workflow), ([id, node]) => [
      id,
      Array.dedupe(
        Array.filterMap(linksOf(node), ([, [source]]) =>
          Record.has(workflow, source) ? Result.succeed(source) : Result.failVoid
        )
      )
    ])
  )
  const { order, stuck } = ordered(Record.keys(workflow), sources)
  const problems = [
    ...linkProblems(workflow, specs),
    ...Array.map(loops(stuck, sources), (nodes) => Problem.cases.Loop.make({ nodes }))
  ]
  if (Array.isReadonlyArrayNonEmpty(problems)) {
    return yield* new InvalidWorkflow({ problems })
  }
  return write(workflow, specs, order, options)
})
