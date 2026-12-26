/**
 * Writes a workflow in ComfyUI's API format as a TypeScript module that
 * builds it with `Graph`, against the node module `comfy codegen` writes
 * (`NodeCodegen`): what `comfy to-ts` prints, so a workflow made in the
 * editor can be changed and given parameters in code.
 *
 * Each node is one statement, after the nodes it reads from and otherwise in
 * the workflow's order: `const image = Nodes.VAEDecode({ ... })`, whose inputs
 * the compiler checks against the class. A link reads its source's output by
 * the name the statement gave it (`const [model, clip] = ...`), by the name its
 * class does (`loader.VAE`) when the outputs read are not the first ones, or as
 * the source itself when it has one output. A value is a literal; a list, which
 * the workflow holds as `{ "__value__": [...] }`, is written as the list, as
 * `Graph` takes it. ComfyUI's V3 dynamic inputs are written the way `Graph`
 * takes them: an Autogrow's copies as a list (or, when it names them from a
 * list, by name), a DynamicCombo's option as an object of its key holding the
 * inputs it adds, or the key alone, and a DynamicGroup's rows as a list of
 * objects. A node whose title is not its class's keeps it.
 *
 * The module makes the same workflow, up to the nodes' ids, which
 * `Graph.compile` numbers from 1, each node after those it reads: the same
 * classes, inputs and titles. A value equal to its input's default is left out,
 * as the class sends the default, unless `keepDefault` asks for it. A node is
 * written as a call of its class only when the class takes and sends exactly
 * what the node holds. Otherwise it is written with
 * `Graph.unchecked("Class", { ... })`, which checks nothing, under a comment
 * saying why (`Generated.unchecked` lists them): a class the specs lack, an
 * input the class does not declare, a value or link its type does not take, a
 * required input left out, and, since the class would send the default, an input
 * with a default the node itself leaves out, unless `omitDefaults` is set. A
 * node's other keys (`_meta` besides its title) are not kept, and a node without
 * a title gets its class's.
 *
 * The module exports what `Graph.compile` returns: the workflow, and the ids of
 * the nodes it was given by name (`ids`), to find a run's results. Those are
 * the output nodes (what their class says is one, such as `SaveImage` and
 * `PreviewImage`) and any other node that no node reads, which would otherwise
 * not be in the workflow. A constant is named after the node's title when it
 * has its own, else the output it is, or its class, in camelCase, cut to 40
 * characters and numbered when taken. A class whose name is no identifier is
 * read by the name the node module exports it under
 * (`Nodes["Image Save|pysssss"]`). The code is laid out the way oxfmt, with the
 * repo's settings, would lay it out.
 *
 * With the module comes where each node, name and input stands in it
 * (`Generated.nodes`), so that a program can show the code and the workflow
 * side by side, or change one from the other.
 *
 * A link to a node or an output the workflow lacks, a list that is not a
 * link (ComfyUI reads every list as one), and nodes that read from each other
 * in a loop are the caller's to fix: `generate` fails with every one of them.
 *
 * Everything here is pure.
 *
 * @since 0.0.4
 */
import { Array, Codegen, Data, Effect, Equal, Option, Predicate, Record, Result, Schema, String } from "effect"
import * as ApiGraph from "../internal/apiGraph.ts"
import { invisible } from "../internal/invisible.ts"
import { typesMatch } from "../internal/linkTypes.ts"
import { listed } from "../internal/listed.ts"
import type { ApiNode } from "../workflow/ApiWorkflow.ts"
import {
  AutogrowNames,
  autogrowNames,
  type DynamicOption,
  InputSpec,
  type InputSlot,
  type NodeSpec,
  socketType
} from "../workflow/NodeSpec.ts"
import {
  commentText,
  declareClasses,
  declaredName,
  type Declared,
  exportsRealName,
  fieldSlots,
  type ComboSpec,
  isFileList,
  isOmittable,
  isPropertyName,
  isWidget,
  literal,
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
   * Also writes a node that leaves out an input with a default as a call of
   * its class, which sends the default: more of the code is checked, and the
   * workflow it makes holds defaults the one given does not. Defaults to
   * `false`, which writes such a node unchecked, so that the workflow it makes
   * is the one given.
   */
  readonly omitDefaults?: boolean | undefined
  /**
   * Which inputs to write although they hold their default, by the node's id
   * and the input's key. Without it none is, as the class sends its defaults.
   */
  readonly keepDefault?: ((nodeId: string, input: string) => boolean) | undefined
  /**
   * How many columns a line has before the formatter breaks it. Defaults to
   * 120. Fewer can change names too: a node whose outputs have no room for a
   * name each (`const [model, clip, vae] = ...`) gets one name, and its outputs
   * are read from that (`loader.VAE`).
   */
  readonly width?: number | undefined
}

/**
 * A node written with `Graph.unchecked`, whose inputs the compiler does not
 * check, and why. `nodeId` is its id in the workflow given.
 *
 * @since 0.0.4
 * @category models
 */
export interface Unchecked {
  readonly nodeId: string
  readonly classType: string
  readonly reason: string
}

/**
 * A part of a module's source, from `start` up to `end`, as `String.slice`
 * takes them.
 *
 * @since 0.0.10
 * @category models
 */
export interface Span {
  readonly start: number
  readonly end: number
}

/**
 * Where a statement declares a name. The name is the node's, or, in
 * `const [model, clip] = ...`, that of its output at `output`.
 *
 * @since 0.0.10
 * @category models
 */
export interface NameSpan extends Span {
  readonly name: string
  readonly output: Option.Option<number>
}

/**
 * Where the code has one of a node's inputs. `key` is what the workflow calls
 * it, such as `steps` or `loras.0.strength`. The span is the whole property,
 * `steps: 20`, and `value` its value, which is the same span for a property
 * written as its name alone and for an item of a list. The inputs that a
 * DynamicCombo's option adds stand inside the DynamicCombo's own span. The list
 * of an Autogrow's copies, or of a DynamicGroup's rows, is no input of the
 * workflow, so only what is in it has spans.
 *
 * @since 0.0.10
 * @category models
 */
export interface InputSpan extends Span {
  readonly key: string
  readonly value: Span
}

/**
 * Where the code has a node: its statement, without the comment on one that is
 * not checked, the names the statement declares, and the inputs it gives, in
 * the order they are written. An input left out, since the class sends its
 * default, is not among them.
 *
 * @since 0.0.10
 * @category models
 */
export interface NodeSpan extends Span {
  readonly nodeId: string
  readonly names: ReadonlyArray<NameSpan>
  readonly inputs: ReadonlyArray<InputSpan>
}

/**
 * A generated module, the nodes it writes without checking their inputs, and
 * where in it each node is, in the order they are written.
 *
 * @since 0.0.4
 * @category models
 */
export interface Generated {
  readonly source: string
  readonly unchecked: ReadonlyArray<Unchecked>
  readonly nodes: ReadonlyArray<NodeSpan>
}

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * One reason a workflow cannot be written as code. `nodeId` is the id of the
 * node whose `input` is at fault.
 *
 * - `MissingSource`: the input links to `source`, which the workflow lacks.
 * - `MissingOutput`: the input links to output `slot` of `source`, whose
 *   class (`sourceClass`) has only `outputs` of them.
 * - `MalformedLink`: the input holds a list that is not a link, `[node, slot]`.
 *   ComfyUI reads every list as a link; a list value is sent as
 *   `{ "__value__": [...] }`.
 * - `Loop`: `nodes` read from each other in a loop, so none can come first.
 *
 * @since 0.0.4
 * @category errors
 */
export const Problem = Schema.TaggedUnion({
  MissingSource: { nodeId: Schema.String, input: Schema.String, source: Schema.String },
  MissingOutput: {
    nodeId: Schema.String,
    input: Schema.String,
    source: Schema.String,
    sourceClass: Schema.String,
    slot: Schema.Int,
    outputs: Schema.Int
  },
  MalformedLink: { nodeId: Schema.String, input: Schema.String },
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
 * const problem = GraphCodegen.Problem.cases.MissingSource.make({ nodeId: "3", input: "model", source: "4" })
 *
 * GraphCodegen.describeProblem(problem) // => "Node 3's model links to node 4, which the workflow does not have. Link it to a node it has."
 * ```
 *
 * @since 0.0.4
 * @category errors
 */
export const describeProblem: (problem: Problem) => string = Problem.match({
  MissingSource: ({ input, nodeId, source }) =>
    `Node ${nodeId}'s ${input} links to node ${source}, which the workflow does not have. Link it to a node it has.`,
  MissingOutput: ({ input, nodeId, outputs, slot, source, sourceClass }) =>
    `Node ${nodeId}'s ${input} links to output ${slot} of node ${source}, but ${sourceClass} has ${outputs} output${outputs === 1 ? "" : "s"}, numbered from 0.`,
  MalformedLink: ({ input, nodeId }) =>
    `Node ${nodeId}'s ${input} holds a list that is not a link ([node, output]). ComfyUI reads every list as a link; send a list value as { "__value__": [...] }.`,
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

// The nodes, whose links form no loop, in an order where each comes after the
// nodes it reads from, taking the first in the workflow's order that can come
// next. `Graph.topo` gives such an order too, but another one, which would
// move the statements of code already generated.
const ordered = (ids: ReadonlyArray<string>, links: ReadonlyArray<ApiGraph.Link>): ReadonlyArray<string> => {
  const linksInto = Array.groupBy(links, ({ nodeId }) => nodeId)
  const placed = new Set<string>()
  const ready = (id: string) =>
    !placed.has(id) &&
    Array.every(
      Option.getOrElse(Record.get(linksInto, id), () => []),
      ({ source }) => placed.has(source)
    )
  const next = () => Array.findFirst(ids, (id) => ready(id))
  for (let found = next(); Option.isSome(found); found = next()) {
    placed.add(found.value)
  }
  return Array.fromIterable(placed)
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

// What a layout is the value of: the workflow's key of one of the node's
// inputs, if it is one.
interface Valued {
  readonly input?: string
}

// A piece of code the formatter does not break: a string, a number, a name.
// A boolean, and a number that is not negative, stays after its key on a line
// too long.
interface Atom extends Valued {
  readonly _tag: "Atom"
  readonly text: string
  readonly kind: "number" | "boolean" | "other"
}

interface List extends Valued {
  readonly _tag: "List"
  readonly items: ReadonlyArray<Layout>
}

interface Entries extends Valued {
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

// The property `key` in a destructuring pattern, bound to `variable`.
const bound = (key: string, variable: string): string => (key === variable ? key : `${key}: ${variable}`)

// A layout as the value of the input that the workflow calls `key`.
const valueOf = (key: string, layout: Layout): Layout => ({ ...layout, input: key })

// Some of the module's code, and the inputs that stand in it.
interface Piece {
  readonly text: string
  readonly inputs: ReadonlyArray<InputSpan>
}

const plain = (text: string): Piece => ({ text, inputs: [] })

const movedSpan = <S extends Span>(span: S, by: number): S => ({ ...span, start: span.start + by, end: span.end + by })

const movedInput = (input: InputSpan, by: number): InputSpan => ({
  ...movedSpan(input, by),
  value: movedSpan(input.value, by)
})

const movedNode = (node: NodeSpan, by: number): NodeSpan => ({
  ...movedSpan(node, by),
  names: Array.map(node.names, (name) => movedSpan(name, by)),
  inputs: Array.map(node.inputs, (input) => movedInput(input, by))
})

const concat = (pieces: ReadonlyArray<Piece>): Piece => {
  const inputs: Array<InputSpan> = []
  let text = ""
  for (const piece of pieces) {
    for (const input of piece.inputs) {
      inputs.push(movedInput(input, text.length))
    }
    text += piece.text
  }
  return { text, inputs }
}

const joined = (pieces: ReadonlyArray<Piece>, separator: string): Piece =>
  concat(Array.intersperse(pieces, plain(separator)))

// The code of a layout, which is all the value of its input, if it is one's.
const marked = ({ input: key }: Layout, piece: Piece): Piece => {
  const all: Span = { start: 0, end: piece.text.length }
  return key === undefined ? piece : { ...piece, inputs: [{ ...all, key, value: all }, ...piece.inputs] }
}

// A property: its name in front of its value, whose input it then is.
const property = (name: string, value: Layout, piece: Piece): Piece => {
  const { inputs, text } = concat([plain(name), piece])
  return {
    text,
    inputs: Array.map(inputs, (each) => (each.key === value.input ? { ...each, start: 0 } : each))
  }
}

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

const spaces = (count: number): string => String.repeat(" ", count)

const flat = (layout: Layout): Piece =>
  marked(
    layout,
    Layout.$match(layout, {
      Atom: ({ text }) => plain(text),
      List: ({ items }) =>
        concat([
          plain("["),
          joined(
            Array.map(items, (item) => flat(item)),
            ", "
          ),
          plain("]")
        ]),
      Entries: ({ entries: properties }) =>
        Array.isReadonlyArrayNonEmpty(properties)
          ? concat([
              plain("{ "),
              joined(
                Array.map(properties, (each) => flatEntry(each)),
                ", "
              ),
              plain(" }")
            ])
          : plain("{}")
    })
  )

const flatEntry = (each: Entry): Piece =>
  isShorthand(each)
    ? marked(each.value, plain(keyCode(each.name)))
    : property(`${keyCode(each.name)}: `, each.value, flat(each.value))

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

// Where a layout stands on lines of `width` columns: it starts at `column`, on
// a line indented by `indent`, and `after` columns follow on its last line (a
// comma, a parenthesis).
interface Standing {
  readonly width: number
  readonly column: number
  readonly indent: number
  readonly after: number
}

const render = (layout: Layout, { after, column, indent, width }: Standing): Piece => {
  const line = flat(layout)
  return Layout.$is("Atom")(layout) ||
    isUnbreakable(layout) ||
    (!alwaysBreaks(layout) && column + textWidth(line.text) + after <= width)
    ? line
    : broken(layout, indent, width)
}

// A list or an object an item a line, indented by `indent`.
const broken = (layout: List | Entries, indent: number, width: number): Piece => {
  const inner = indent + 2
  const standing = (index: number, count: number): Standing => ({
    width,
    column: inner,
    indent: inner,
    after: index < count - 1 ? 1 : 0
  })
  const lines = isEntries(layout)
    ? Array.map(layout.entries, (each, index) => renderEntry(each, standing(index, layout.entries.length)))
    : isNumbers(layout.items)
      ? [filled(layout.items, inner, width)]
      : Array.map(layout.items, (item, index) => render(item, standing(index, layout.items.length)))
  const [open, close] = isEntries(layout) ? ["{", "}"] : ["[", "]"]
  return marked(
    layout,
    concat([
      plain(`${open}\n${spaces(inner)}`),
      joined(lines, `,\n${spaces(inner)}`),
      plain(`\n${spaces(indent)}${close}`)
    ])
  )
}

// Numbers as many to a line as fit, each but the last followed by a comma.
const filled = (items: ReadonlyArray<Layout>, indent: number, width: number): Piece => {
  const texts = Array.map(items, (item, index) => concat([flat(item), plain(index < items.length - 1 ? "," : "")]))
  const pieces: Array<Piece> = []
  let column = indent
  for (const [index, each] of texts.entries()) {
    if (index > 0) {
      const previous = texts[index - 1]?.text ?? ""
      const fits = column + textWidth(previous) + 1 + textWidth(each.text) <= width
      pieces.push(plain(fits ? " " : `\n${spaces(indent)}`))
      column = fits ? column + textWidth(previous) + 1 : indent
    }
    pieces.push(each)
  }
  return concat(pieces)
}

// A property on a line indented by `indent`. A value the formatter cannot
// break goes on a line of its own when it does not fit after its key, unless
// the key is shorter than 5 columns or the value a boolean or a number that
// is not negative; a list or an object starts after its key.
const renderEntry = (each: Entry, { after, indent, width }: Standing): Piece => {
  const key = keyCode(each.name)
  if (isShorthand(each)) {
    return flatEntry(each)
  }
  const { value } = each
  const head = `${key}: `
  const start = indent + textWidth(head)
  if (isUnbreakable(value) || start + 1 > width) {
    const line = flat(value)
    const stays =
      Layout.$is("Atom")(value) &&
      (value.kind === "boolean" || (value.kind === "number" && !String.startsWith(line.text, "-")))
    const next = indent + 2
    return start + textWidth(line.text) + after <= width || textWidth(key) < 5 || stays
      ? property(head, value, line)
      : property(`${key}:\n${spaces(next)}`, value, render(value, { width, column: next, indent: next, after }))
  }
  return property(head, value, render(value, { width, column: start, indent, after }))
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
// ComfyUI has, is written as `undefined`, which `Graph` leaves out as JSON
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

// An input's value as a literal: a list as the list, since `Graph` sends it
// as a workflow holds it.
const valueLayout = (value: unknown): Layout =>
  Option.match(listIn(value), { onNone: () => jsonLayout(value), onSome: (found) => jsonLayout(found) })

// A value as a reason shows it, cut short.
const shown = (value: unknown): string => {
  const { text } = flat(valueLayout(value))
  return text.length > 40 ? `${String.slice(text, 0, 37)}...` : text
}

// -----------------------------------------------------------------------------
// Reading a node's inputs as its class takes them
// -----------------------------------------------------------------------------

// What a link into an input reads: the code for it, and the type of output it
// is, or `None` for an output of an unchecked node, which links to any input.
interface Source {
  readonly code: string
  readonly type: Option.Option<string>
}

// What the input `key` holds as code: a link as its source's output, a value as
// a literal.
const inputLayout = (key: string, value: unknown, source: (link: Link) => Source): Layout =>
  valueOf(
    key,
    Option.match(ApiGraph.asLink(value), {
      onNone: () => valueLayout(value),
      onSome: (link) => atom(source(link).code)
    })
  )

interface Reading {
  readonly classType: string
  readonly inputs: Readonly<Record<string, unknown>>
  readonly source: (link: Link) => Source
  readonly omitDefaults: boolean
  readonly keepDefault: (input: string) => boolean
}

// The properties written for some inputs, and the workflow's keys they read.
interface Read {
  readonly properties: ReadonlyArray<Entry>
  readonly used: ReadonlyArray<string>
}

const nothing: Read = { properties: [], used: [] }

const quoted = (key: string): string => literal(key)

// The types of output that link into an input, as `Graph` types it, or `None`
// for one that takes no link: a DynamicCombo matches a link against none of its
// options.
const linkType = (slot: InputSlot): Option.Option<string> =>
  InputSpec.match(slot.spec, {
    Link: () => Option.some(socketType(slot)),
    Int: () => Option.some(socketType(slot)),
    Float: () => Option.some(socketType(slot)),
    String: () => Option.some(socketType(slot)),
    Boolean: () => Option.some(socketType(slot)),
    Combo: () => Option.some(socketType(slot)),
    Opaque: () => Option.some("*"),
    Dynamic: () => Option.some("*"),
    DynamicCombo: () => Option.none(),
    DynamicGroup: () => Option.none(),
    Autogrow: () => Option.none()
  })

// Whether an input takes a link from `source`. An output of an unchecked node
// links to any input that takes a link.
const takesLink = (slot: InputSlot, source: Source): boolean =>
  Option.exists(linkType(slot), (expected) =>
    Option.match(source.type, { onNone: () => true, onSome: (received) => typesMatch(received, expected) })
  )

// Whether a choice input's type takes `value` as one of its choices: any
// string for a server file.
const isChoiceOf = (combo: ComboSpec, value: unknown): boolean =>
  isFileList(combo) ? Predicate.isString(value) : Array.some(combo.options, (choice) => choice === value)

// Whether an input's type takes a value, as the generated class types it: one
// choice, or, for an input that takes several, a list of them and not one alone.
const takesValue = (slot: InputSlot, value: unknown): boolean =>
  InputSpec.match(slot.spec, {
    Int: () => Predicate.isNumber(value),
    Float: () => Predicate.isNumber(value),
    String: () => Predicate.isString(value),
    Boolean: () => Predicate.isBoolean(value),
    Combo: (combo) =>
      combo.multiselect === true
        ? Option.exists(listIn(value), (choices) => Array.every(choices, (choice) => isChoiceOf(combo, choice)))
        : isChoiceOf(combo, value),
    Opaque: () => true,
    Dynamic: () => true,
    Link: () => isWidget(slot),
    DynamicCombo: () => false,
    DynamicGroup: () => false,
    Autogrow: () => false
  })

const typesText = (types: string): string => String.replaceAll(types, ",", " or ")

// The code for what `key` holds when the input's type takes it.
const given = (slot: InputSlot, key: string, value: unknown, reading: Reading): Result.Result<Layout, string> =>
  Option.match(ApiGraph.asLink(value), {
    onSome: (link) => {
      const source = reading.source(link)
      return takesLink(slot, source)
        ? Result.succeed(valueOf(key, atom(source.code)))
        : Result.fail(
            Option.match(Option.all([linkType(slot), source.type]), {
              onNone: () => `${quoted(key)} takes no link`,
              onSome: ([expected, received]) =>
                `${quoted(key)} takes ${typesText(expected)}, and its link gives ${received}`
            })
          )
    },
    onNone: () =>
      takesValue(slot, value)
        ? Result.succeed(valueOf(key, valueLayout(value)))
        : Result.fail(`${reading.classType} does not take ${shown(value)} for ${quoted(key)}`)
  })

// An input the workflow leaves out: fine when the class sends nothing for it,
// or when its default may be added.
const leftOut = (slot: InputSlot, key: string, reading: Reading): Result.Result<Read, string> => {
  const sent = sentDefault(slot)
  if (sent !== undefined) {
    return reading.omitDefaults
      ? Result.succeed(nothing)
      : Result.fail(`the workflow leaves out ${quoted(key)}, which ${reading.classType} would send as ${shown(sent)}`)
  }
  return isOmittable(slot)
    ? Result.succeed(nothing)
    : Result.fail(`the workflow leaves out ${quoted(key)}, which ${reading.classType} needs`)
}

// Whether an input holds what its class sends when it is left out.
const holdsDefault = (slot: InputSlot, value: unknown): boolean =>
  Equal.equals(
    Option.getOrElse(listIn(value), () => value),
    sentDefault(slot)
  )

// A value the class sends when it is left out is, unless someone wants to see it.
const readValue = (slot: InputSlot, key: string, reading: Reading): Result.Result<Read, string> =>
  Option.match(Record.get(reading.inputs, key), {
    onNone: () => leftOut(slot, key, reading),
    onSome: (value) =>
      Result.map(given(slot, key, value, reading), (layout): Read => ({
        properties: holdsDefault(slot, value) && !reading.keepDefault(key) ? [] : [entry(slot.name, layout)],
        used: [key]
      }))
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
      Array.isArray(value)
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
                      valueOf(
                        key,
                        Array.isReadonlyArrayNonEmpty(branch.properties)
                          ? entries([entry(option.key, entries(branch.properties))])
                          : stringAtom(option.key)
                      )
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
  const present = Array.getSomes(
    Array.map(autogrowNames(grow.names), (name, index) =>
      Option.map(
        Record.get(reading.inputs, `${key}.${name}`),
        (value) => ({ name, index, key: `${key}.${name}`, value }) as const
      )
    )
  )
  return Result.map(
    Result.all(Array.map(present, (copy) => given(template, copy.key, copy.value, reading))),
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

// A row index as `Graph` writes it: a whole number in decimal, below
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
  const rows = Array.getSomes(
    Array.map(Record.keys(reading.inputs), (input) =>
      Option.flatMap(String.startsWith(input, `${key}.`) ? Option.some(input) : Option.none(), (row) =>
        Option.flatMap(Array.head(String.split(String.slice(row, key.length + 1), ".")), (index) =>
          rowIndex(index, group.max)
        )
      )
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

// A dynamic input `Graph` cannot check: the dotted names under it, as they are.
const readDotted = (slot: InputSlot, key: string, reading: Reading): Read => {
  const keys = Array.filter(Record.keys(reading.inputs), (input) => String.startsWith(input, `${key}.`))
  return {
    properties: Array.getSomes(
      Array.map(keys, (input) =>
        Option.map(Record.get(reading.inputs, input), (value) =>
          entry(
            `${slot.name}${String.slice(input, key.length)}`,
            inputLayout(input, value, (link) => reading.source(link))
          )
        )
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

// A node's inputs as its class takes them, or why it cannot take them as they
// are.
const readNode = (spec: NodeSpec, reading: Reading): Result.Result<ReadonlyArray<Entry>, string> =>
  Result.flatMap(readInputs(nodeSlots(spec), "", reading), ({ properties, used }) => {
    const unread = Array.filter(Record.keys(reading.inputs), (key) => !Array.contains(used, key))
    return Array.isReadonlyArrayNonEmpty(unread)
      ? Result.fail(
          `the workflow gives ${listed(
            Array.map(unread, (key) => quoted(key)),
            "and"
          )}, which ${spec.classType} does not declare`
        )
      : Result.succeed(properties)
  })

// -----------------------------------------------------------------------------
// Writing
// -----------------------------------------------------------------------------

const { code, docComment } = Codegen

// One node's statement. `binding` is what it declares: the node's name, or
// those of its outputs. It calls `member` of `object` (`.VAEDecode` of `Nodes`),
// and `classType` is the class's name when it is called with it, as
// `Graph.unchecked` is.
interface Statement {
  readonly nodeId: string
  readonly comment: Option.Option<string>
  readonly binding: Binding
  readonly object: Codegen.Fragment
  readonly member: string
  readonly classType: Option.Option<string>
  readonly properties: ReadonlyArray<Entry>
  readonly title: Option.Option<string>
}

type Binding = Data.TaggedEnum<{
  Whole: { readonly name: string }
  Outputs: { readonly names: ReadonlyArray<string> }
}>

const Binding = Data.taggedEnum<Binding>()

const bindingCode = (binding: Binding): string =>
  Binding.$match(binding, {
    Whole: ({ name }) => name,
    Outputs: ({ names }) => `[${Array.join(names, ", ")}]`
  })

// Where the names of a binding are, when it starts at `start`.
const nameSpans = (binding: Binding, start: number): ReadonlyArray<NameSpan> =>
  Binding.$match(binding, {
    Whole: ({ name }) => [{ name, output: Option.none(), start, end: start + name.length }],
    Outputs: ({ names }) =>
      Array.map(names, (name, output) => {
        const before = Array.reduce(Array.take(names, output), start + 1, (sum, each) => sum + each.length + 2)
        return { name, output: Option.some(output), start: before, end: before + name.length }
      })
  })

const declares = "const "

// What a statement has before its arguments, `const image = Nodes.VAEDecode`.
// `column` is where its last line ends, and `indent` how far that is indented.
interface Head {
  readonly text: string
  readonly column: number
  readonly indent: number
}

// When it and the parenthesis have no room on a line, the formatter breaks a call
// with arguments inside the brackets around its class's name, if it has those,
// and any other call after the `=`, and then inside the brackets if need be.
const statementHead = ({ binding, member }: Statement, object: string, hasArguments: boolean, width: number): Head => {
  const declared = `${declares}${bindingCode(binding)} =`
  const parentheses = hasArguments ? 1 : 2
  const line = `${declared} ${object}${member}`
  if (textWidth(line) + parentheses <= width) {
    return { text: line, column: textWidth(line), indent: 0 }
  }
  const hasBrackets = String.startsWith(member, "[")
  const inBrackets = (before: string, indent: number): Head => ({
    text: `${before}${object}[\n${spaces(indent + 2)}${String.slice(member, 1, -1)}\n${spaces(indent)}]`,
    column: indent + 1,
    indent
  })
  if (hasArguments && hasBrackets && textWidth(`${declared} ${object}[`) <= width) {
    return inBrackets(`${declared} `, 0)
  }
  const moved = `  ${object}${member}`
  return hasBrackets && textWidth(moved) + parentheses > width
    ? inBrackets(`${declared}\n  `, 2)
    : { text: `${declared}\n${moved}`, column: textWidth(moved), indent: 2 }
}

// A statement as the formatter lays out a call: its arguments on one line when
// they fit; else, when the inputs are the last argument, those broken after what
// comes before them; else an argument a line, since the formatter breaks an
// object that is not the last argument only with the others.
const statementPiece = (statement: Statement, object: string, width: number): Piece => {
  const inputs = entries(statement.properties)
  const leading = Option.toArray(Option.map(statement.classType, (classType) => stringAtom(classType)))
  const title = Option.toArray(Option.map(statement.title, (text) => stringAtom(text)))
  // `{}` only holds the place before a title.
  const hasInputs = Array.isReadonlyArrayNonEmpty(statement.properties) || Array.isReadonlyArrayNonEmpty(title)
  const args: ReadonlyArray<Layout> = [...leading, ...(hasInputs ? [inputs] : []), ...title]
  const line = concat([
    plain("("),
    joined(
      Array.map(args, (arg) => flat(arg)),
      ", "
    ),
    plain(")")
  ])
  const hasArguments = Array.isReadonlyArrayNonEmpty(args)
  const { column, indent, text } = statementHead(statement, object, hasArguments, width)
  const canBeFlat = !Array.some(args, (arg) => alwaysBreaks(arg))
  if (!hasArguments || (canBeFlat && column + textWidth(line.text) <= width)) {
    return concat([plain(text), line])
  }
  const before = `(${Array.join(
    Array.map(leading, (arg) => `${arg.text}, `),
    ""
  )}`
  const endsInInputs = !Array.isReadonlyArrayNonEmpty(title) && !isUnbreakable(inputs)
  if (endsInInputs && column + textWidth(before) + 1 <= width) {
    return concat([plain(`${text}${before}`), broken(inputs, indent, width), plain(")")])
  }
  const inner = indent + 2
  const lines = Array.map(args, (arg, index) =>
    render(arg, { width, column: inner, indent: inner, after: index < args.length - 1 ? 1 : 0 })
  )
  return concat([
    plain(`${text}(\n${spaces(inner)}`),
    joined(lines, `,\n${spaces(inner)}`),
    plain(`\n${spaces(indent)})`)
  ])
}

// The code of a statement under its comment. As the module is printed, `wrote`
// hears where in that code the node is.
const statementCode = (statement: Statement, width: number, wrote: (node: NodeSpan) => void): Codegen.Fragment =>
  Codegen.deferred((renderFragment) => {
    const comment = Option.match(statement.comment, {
      onNone: () => "",
      onSome: (text) =>
        Array.join(
          Array.map(String.split(commentText(`Not checked: ${text}.`), "\n"), (line) => `// ${line}\n`),
          ""
        )
    })
    const { inputs, text } = statementPiece(statement, renderFragment(statement.object), width)
    wrote(
      movedNode(
        {
          nodeId: statement.nodeId,
          start: 0,
          end: text.length,
          names: nameSpans(statement.binding, declares.length),
          inputs
        },
        comment.length
      )
    )
    return `${comment}${text}`
  })

// The nodes where the module has them: their statements follow the imports and
// a blank line, each on a line after the one before.
const placed = (source: string, statements: ReadonlyArray<NodeSpan>): ReadonlyArray<NodeSpan> => {
  const first = Option.match(String.indexOf(source, "\n\n"), { onNone: () => 0, onSome: (at) => at + 2 })
  const [, nodes] = Array.mapAccum(statements, first, (at, node) => [at + node.end + 1, movedNode(node, at)] as const)
  return nodes
}

// How the module reaches a class: by its name when it keeps it or is also
// exported under it (`Nodes.KSampler`, `Nodes["Image Save|pysssss"]`), and by
// its binding otherwise, as `NodeCodegen` writes it. Which name a class keeps
// does not depend on the other classes, so the code matches a module written
// for more classes than the workflow uses.
const access = (declared: Declared): string =>
  declared.binding.name === declared.spec.classType || exportsRealName(declared)
    ? memberCode(declared.spec.classType)
    : `.${declared.binding.name}`

// The title a node holds, if any.
const titleOf = ({ _meta: meta }: ApiNode): string | undefined => meta?.title

// A name from a node's title, when the title is its own and has a letter or a
// digit.
const ownName = (node: ApiNode, classTitle: string): Option.Option<string> => {
  const title = titleOf(node)
  return title === undefined || title === classTitle ? Option.none() : nameOf(title)
}

const nameOf = (text: string): Option.Option<string> =>
  Option.filter(Option.some(camelCase(text)), (name) => name !== "")

// A node's inputs as they are, for `Graph.unchecked`, which sends them as given.
const givenAsIs = (node: ApiNode, source: (link: Link) => Source): ReadonlyArray<Entry> =>
  Array.map(Record.toEntries(node.inputs), ([key, value]) =>
    entry(
      key,
      inputLayout(key, value, (link) => source(link))
    )
  )

// What a node's outputs are named after in `const [model, clip] = ...`, when
// its first ones are all that is read of it: themselves, or, for one alone, the
// node's own title. None when an output's name is a number, which is then what
// that position reads.
const outputBases = (
  outputs: ReadonlyArray<string>,
  read: ReadonlySet<number>,
  own: Option.Option<string>
): Option.Option<ReadonlyArray<string>> => {
  const first = Array.take(outputs, read.size)
  return outputs.length > 1 &&
    Array.every(first, (_, slot) => read.has(slot)) &&
    !Array.some(outputs, (name) => /^\d+$/.test(name))
    ? Option.some(
        Array.map(first, (output) =>
          Option.getOrElse(
            Option.orElse(read.size === 1 ? own : Option.none(), () => nameOf(output)),
            () => "output"
          )
        )
      )
    : Option.none()
}

const write = (
  workflow: Readonly<Record<string, ApiNode>>,
  specs: Readonly<Record<string, NodeSpec>>,
  links: ReadonlyArray<ApiGraph.Link>,
  options: Options
): Generated => {
  const { width = 120 } = options
  const module = new Codegen.Module()
  // Registered, so that they are printed in this order and not as they are used.
  const graphImport = module.addImport({
    module: options.importFrom ?? "effect-comfy/graph",
    kind: "Named",
    imported: "Graph",
    local: "Graph",
    typeOnly: false,
    attributes: ""
  })
  const nodesImport = module.addImport({
    module: options.nodesFrom ?? "./nodes.ts",
    kind: "Namespace",
    imported: "*",
    local: "Nodes",
    typeOnly: false,
    attributes: ""
  })
  const workflowName = module.declare(declaredName(options.name ?? "workflow"))
  const idsName = module.declare("ids")
  const exported = new Map(
    Array.map(declareClasses(specs).classes, (declared) => [declared.spec.classType, declared] as const)
  )
  const nodes = Array.getSomes(
    Array.map(ordered(Record.keys(workflow), links), (id) =>
      Option.map(Record.get(workflow, id), (node) => ({ id, node, spec: Record.get(specs, node.class_type) }))
    )
  )
  // The outputs of each node that others read.
  const readFrom = new Map<string, Set<number>>()
  for (const { slot, source } of links) {
    readFrom.set(source, (readFrom.get(source) ?? new Set()).add(slot))
  }

  // The names taken so far: the exports', and two that a module TypeScript
  // compiles to CommonJS cannot declare.
  const taken = new Set([workflowName.name, idsName.name, "require", "exports"])
  const take = (bases: ReadonlyArray<string>): ReadonlyArray<string> =>
    Array.map(bases, (base) => {
      const name = freeName(base, taken)
      taken.add(name)
      return name
    })

  // How the nodes written so far are read, by output.
  const sources = new Map<string, (slot: number) => Source>()
  const source = ([id, slot]: Link): Source =>
    Option.match(Option.fromUndefinedOr(sources.get(id)), {
      onNone: () => ({ code: id, type: Option.none() }),
      onSome: (read) => read(slot)
    })

  const unchecked: Array<Unchecked> = []
  const statements: Array<Codegen.Fragment> = []
  const compiled: Array<string> = []
  // The nodes as the module is printed, each from where its statement's comment starts.
  const written: Array<NodeSpan> = []
  const add = (statement: Statement) => {
    statements.push(statementCode(statement, width, (node) => written.push(node)))
  }
  for (const { id, node, spec } of nodes) {
    const slots = readFrom.get(id) ?? new Set<number>()
    const own = ownName(
      node,
      Option.match(spec, { onNone: () => node.class_type, onSome: (known) => known.displayName })
    )
    const wholeName = Option.getOrElse(
      Option.orElse(own, () => nameOf(node.class_type)),
      () => "node"
    )
    const isCompiled = slots.size === 0 || Option.exists(spec, (known) => known.outputNode)
    const title = Option.fromUndefinedOr(titleOf(node))
    const read = Option.match(spec, {
      onNone: () => Result.fail(`${quoted(node.class_type)} is not in the node list`),
      onSome: (known) =>
        Result.map(
          readNode(known, {
            classType: node.class_type,
            inputs: node.inputs,
            source: (link) => source(link),
            omitDefaults: options.omitDefaults === true,
            keepDefault: (input) => options.keepDefault?.(id, input) === true
          }),
          (properties) => ({ spec: known, properties })
        )
    })
    if (Result.isFailure(read)) {
      const name = Array.join(take([wholeName]), "")
      sources.set(id, (slot) => ({ code: `${name}.output(${slot})`, type: Option.none() }))
      if (isCompiled) {
        compiled.push(name)
      }
      unchecked.push({ nodeId: id, classType: node.class_type, reason: read.failure })
      add({
        nodeId: id,
        comment: Option.some(read.failure),
        binding: Binding.Whole({ name }),
        object: graphImport,
        member: ".unchecked",
        classType: Option.some(node.class_type),
        properties: givenAsIs(node, (link) => source(link)),
        title: Option.filter(title, (text) => text !== node.class_type)
      })
      continue
    }
    const { properties, spec: known } = read.success
    const outputs = outputNames(known)
    const reach = Option.match(Option.fromUndefinedOr(exported.get(known.classType)), {
      onNone: () => memberCode(known.classType),
      onSome: (found) => access(found)
    })
    const typeOf = (slot: number) => Option.map(Array.get(known.outputs, slot), (output) => output.type)
    const bases = Option.filter(
      isCompiled ? Option.none() : outputBases(outputs, slots, own),
      // With room for a number after each name.
      (each) => textWidth(`const [${Array.join(each, "99, ")}99] = Nodes${reach}({`) <= width
    )
    const names = take(Option.getOrElse(bases, () => [wholeName]))
    const whole = Array.join(names, ", ")
    sources.set(id, (slot) => ({
      code: Option.isSome(bases)
        ? Option.getOrElse(Array.get(names, slot), () => whole)
        : outputs.length === 1
          ? whole
          : `${whole}${memberCode(Option.getOrElse(Array.get(outputs, slot), () => `${slot}`))}`,
      type: typeOf(slot)
    }))
    if (isCompiled) {
      compiled.push(whole)
    }
    add({
      nodeId: id,
      comment: Option.none(),
      binding: Option.isSome(bases) ? Binding.Outputs({ names }) : Binding.Whole({ name: whole }),
      object: nodesImport,
      member: reach,
      classType: Option.none(),
      properties,
      title: Option.filter(title, (text) => text !== known.displayName)
    })
  }

  if (Array.isReadonlyArrayNonEmpty(statements)) {
    module.add(Codegen.join(statements, "\n"))
  }
  const binding = `{ ${bound("workflow", workflowName.name)}, ${bound("ids", idsName.name)} }`
  const record = entries(Array.map(compiled, (name) => entry(name, atom(name))))
  module.add(
    code`${docComment([
      `Written by \`comfy to-ts\` from a ComfyUI workflow. \`${workflowName.name}\` is the workflow`,
      `these nodes make, in ComfyUI's API format, and \`${idsName.name}\` the ids that the nodes`,
      "given have there, to find their results in a run's outputs."
    ])}export const ${binding} = ${graphImport}.compile(${render(record, { width, column: textWidth(`export const ${binding} = Graph.compile(`), indent: 0, after: 1 }).text})`
  )
  const printed = module.print()
  return { source: printed, unchecked, nodes: placed(printed, written) }
}

/**
 * Writes a workflow as a module that makes it with `Graph`, over the node
 * module `NodeCodegen.generate` writes for `specs`, imported as `Nodes`. A
 * class `specs` lacks is written with `Graph.unchecked`. It fails with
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
 * String.includes(source, 'const [photo] = Nodes.LoadImage({ image: "cat.png" }, "Photo")') // => true
 * String.includes(source, 'const saveImage = Nodes.SaveImage({ images: photo, filename_prefix: "cat" })') // => true
 * String.includes(source, "export const { workflow, ids } = Graph.compile({ saveImage })") // => true
 * unchecked // => []
 * ```
 *
 * **Example** (Writing a class the node list lacks by its name)
 *
 * ```ts import.meta.vitest
 * import { Effect, String } from "effect"
 * import { Graph, GraphCodegen } from "effect-comfy/graph"
 *
 * const { workflow } = Graph.compile({ madeUp: Graph.unchecked("MadeUp", { strength: 2 }) })
 * const { source, unchecked } = Effect.runSync(GraphCodegen.generate(workflow, {}))
 *
 * String.includes(source, 'const madeUp = Graph.unchecked("MadeUp", { strength: 2 })') // => true
 * unchecked // => [{ nodeId: "1", classType: "MadeUp", reason: '"MadeUp" is not in the node list' }]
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
  const { graph, links, malformed, missing } = ApiGraph.fromNodes(workflow)
  const problems = [
    ...Array.map(malformed, (input) => Problem.cases.MalformedLink.make(input)),
    ...Array.map(missing, (link) => Problem.cases.MissingSource.make(link)),
    ...Array.map(ApiGraph.missingOutputs(workflow, specs, links), (link) => Problem.cases.MissingOutput.make(link)),
    ...Array.map(ApiGraph.loops(graph), (nodes) => Problem.cases.Loop.make({ nodes }))
  ]
  if (Array.isReadonlyArrayNonEmpty(problems)) {
    return yield* new InvalidWorkflow({ problems })
  }
  return write(workflow, specs, links, options)
})
