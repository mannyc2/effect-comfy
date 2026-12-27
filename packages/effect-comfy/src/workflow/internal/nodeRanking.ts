/**
 * The node classes that fit a node's output or input, the likeliest first, for
 * `NodeSuggestions`.
 *
 * Hundreds of classes take an `IMAGE`, so the order is what matters. It comes
 * from how often ComfyUI's templates and node packs link the two
 * (`nodeLinks.json`) and, where they never do, from the definitions.
 * `docs/workflows.md`, "What to link to a node", says how it was tried.
 */
import { Array, Number, Option, Order, pipe, Record, Result, String } from "effect"
import { isAnyType, typesMatch } from "../../internal/linkTypes.ts"
import * as NodeSpec from "../NodeSpec.ts"
import * as EditorInputs from "../../internal/editorInputs.ts"

/**
 * How many templates and packs link an output to an input: by the class that
 * the link comes from, the number of its output, the class that it goes to, and
 * the name of its input as `countedAs` gives it.
 */
export type NodeLinks = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>>>
>

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

/** A class that fits, and which input or output of it to link. */
export interface Fit<Slot> {
  readonly spec: NodeSpec.NodeSpec
  readonly slot: Slot
  /** How many templates and packs link the two this way. */
  readonly seen: number
}

/** An output of a class, and its place among them. */
export interface Output extends NodeSpec.OutputSlot {
  readonly index: number
}

/** The outputs of a class. */
export const outputsOf = (spec: NodeSpec.NodeSpec): ReadonlyArray<Output> =>
  Array.map(spec.outputs, (output, index) => ({ ...output, index }))

/** The types an output can have, as `NodeSpec.socketType` has those of an input. */
export const typeOf = ({ allowedTypes, type }: NodeSpec.OutputSlot): string =>
  allowedTypes === undefined ? type : Array.join(allowedTypes, ",")

/**
 * The name that an input is counted by. The copies of a list that grows and the
 * rows of a group count as one: `images.image3` as `images.image0`, `values.c`
 * as `values.a`, and `loras.1.model` as `loras.0.model`. An option's `place.x`
 * and `place.y` then count as one too, and the same nodes go to both.
 */
export const countedAs = (name: string): string =>
  pipe(name, String.replace(/(?<=\..*?)\d+(?=\.|$)/gu, "0"), String.replace(/(?<=\.)[a-z](?=\.|$)/gu, "a"))

// Whether a link can go to the input itself. ComfyUI takes none for one that
// only holds others, nor for a DynamicCombo, whose value has to be a choice.
const isLinkable = (slot: NodeSpec.InputSlot): boolean =>
  NodeSpec.InputSpec.isAnyOf(["Link", "Int", "Float", "String", "Boolean", "Combo", "Opaque"])(slot.spec)

/**
 * What links can go to: these inputs, or those that they hold. A DynamicCombo
 * gives those of all its options. Of the copies that an Autogrow grows and the
 * rows of a DynamicGroup it gives the first, or `every` one.
 */
export const socketsOf = (
  slots: ReadonlyArray<NodeSpec.InputSlot>,
  copies: "first" | "every" = "first"
): ReadonlyArray<NodeSpec.InputSlot> =>
  Array.flatMap(slots, (slot) =>
    NodeSpec.InputSpec.match(slot.spec, {
      Link: () => [slot],
      Int: () => [slot],
      Float: () => [slot],
      String: () => [slot],
      Boolean: () => [slot],
      Combo: () => [slot],
      Opaque: () => [slot],
      DynamicCombo: ({ options }) =>
        Array.flatMap(options, ({ key }) => socketsOf(NodeSpec.expandedInputs(slot, key), copies)),
      DynamicGroup: ({ max }) =>
        socketsOf(
          copies === "every"
            ? NodeSpec.expandedInputs(slot, max)
            : // It has at least `min` rows.
              Array.filter(NodeSpec.expandedInputs(slot, 1), ({ name }) => String.startsWith(name, `${slot.name}.0.`)),
          copies
        ),
      Autogrow: ({ min, names, required, template }) =>
        socketsOf(
          copies === "every"
            ? NodeSpec.expandedInputs(slot, undefined)
            : // `expandedInputs` would read the template again for each of its copies.
              Array.map(Array.take(NodeSpec.autogrowNames(names), 1), (name) =>
                NodeSpec.inputSlot(`${slot.name}.${name}`, template, required && min > 0)
              ),
          copies
        ),
      Dynamic: () => []
    })
  )

/** Whether the input is a socket alone, with no widget whose value a link would replace. */
export const isSocket = ({ forceInput, socketless, spec, widgetType }: NodeSpec.InputSlot): boolean => {
  const type = NodeSpec.typeOf(spec)
  return (
    forceInput ||
    (NodeSpec.InputSpec.guards.Link(spec) &&
      socketless !== true &&
      (widgetType ?? type) === type &&
      !Array.contains<string>(EditorInputs.widgetTypes, type))
  )
}

// What the definitions alone say of an input or output of a class.
interface Way<Slot> {
  readonly slot: Slot
  /** How often links of such a type go to it or come from it, whatever the class at the other end. */
  readonly usual: number
  /** Whether the output and the input have the same name (2), or one has the other's in it (1). */
  readonly alike: number
  /** Whether the types are the same, neither of them any type. */
  readonly exact: boolean
  readonly socket: boolean
  readonly seen: number
}

interface Ranked<Slot> extends Fit<Slot>, Way<Slot> {
  /** Whether both classes are of one custom node, and the types the same. */
  readonly kin: boolean
}

const most = <A>(of: (item: A) => number): Order.Order<A> =>
  Order.mapInput(Order.flip(Order.Number), (item) => of(item))
const first = <A>(is: (item: A) => boolean): Order.Order<A> =>
  Order.mapInput(Order.flip(Order.Boolean), (item) => is(item))

// Which input or output of a class to link.
const byWay: Order.Order<Way<unknown>> = Order.combineAll([
  most(({ seen }) => seen),
  most(({ alike }) => alike),
  first(({ exact }) => exact),
  first(({ socket }) => socket)
])

const byLikelihood: Order.Order<Ranked<unknown>> = Order.combineAll([
  most(({ seen }) => seen),
  first(({ kin }) => kin),
  most(({ usual }) => usual),
  first(({ exact }) => exact),
  first(({ socket }) => socket),
  most(({ alike }) => alike)
])

// The letters of a name, for comparing: `images.image0` has the "image" of `IMAGE`.
const wordOf = (name: string): string => String.replace(String.toLowerCase(name), /\P{L}/gu, "")

const likeness = (output: string, input: string): number => {
  const [given, taken] = [wordOf(output), wordOf(input)]
  if (given === "" || taken === "") {
    return 0
  }
  return given === taken ? 2 : String.includes(given, taken) || String.includes(taken, given) ? 1 : 0
}

const isExact = (one: string, other: string): boolean => !isAnyType(one) && !isAnyType(other)

type Row = NodeLinks[string][string]

const none: Readonly<Record<string, never>> = {}

// What an output is linked to, by class and input.
const rowOf = (links: NodeLinks, { classType }: NodeSpec.NodeSpec, output: number): Row =>
  Option.getOrElse(
    Option.flatMap(Record.get(links, classType), (outputs) => Record.get(outputs, `${output}`)),
    () => none
  )

const countIn = (row: Row, { classType }: NodeSpec.NodeSpec, input: string): number =>
  Option.getOrElse(
    Option.flatMap(Record.get(row, classType), (inputs) => Record.get(inputs, countedAs(input))),
    () => 0
  )

const rank = <Slot>(
  specs: Specs,
  node: NodeSpec.NodeSpec,
  waysOf: (spec: NodeSpec.NodeSpec) => ReadonlyArray<Way<Slot>>
): ReadonlyArray<Fit<Slot>> => {
  const isCustom = String.startsWith(node.module, "custom_nodes.")
  const fits = Array.filterMap(Record.values(specs), (spec): Result.Result<Ranked<Slot>, void> => {
    const ways = spec.deprecated === true ? [] : waysOf(spec)
    if (!Array.isReadonlyArrayNonEmpty(ways)) {
      return Result.failVoid
    }
    const way = Array.min(ways, byWay)
    return Result.succeed({ ...way, spec, kin: isCustom && spec.module === node.module && way.exact })
  })
  return Array.sort(fits, byLikelihood)
}

interface End {
  readonly classType: string
  readonly input: string
  readonly count: number
}

// What a row links to, as a list.
const endsOf = (row: Row): ReadonlyArray<End> =>
  Array.flatMap(Record.toEntries(row), ([classType, inputs]) =>
    Array.map(Record.toEntries(inputs), ([input, count]) => ({ classType, input, count }))
  )

const sumOf = (ends: ReadonlyArray<End>): number => Number.sumAll(Array.map(ends, ({ count }) => count))

const inputKey = (classType: string, input: string): string => `${classType}\n${countedAs(input)}`

// How often each input is linked, by its class and name.
const uses = (rows: ReadonlyArray<Row>): Readonly<Record<string, number>> =>
  Record.map(
    Array.groupBy(
      Array.flatMap(rows, (row) => endsOf(row)),
      ({ classType, input }) => inputKey(classType, input)
    ),
    (same) => sumOf(same)
  )

/** The classes that take an output of `node`, each with the input to link. */
export const takersOf = (
  links: NodeLinks,
  specs: Specs,
  node: NodeSpec.NodeSpec,
  output: Output
): ReadonlyArray<Fit<NodeSpec.InputSlot>> => {
  const given = typeOf(output)
  const row = rowOf(links, node, output.index)
  // Links of other types go to an input of any type too. For an output of one type
  // only those from outputs of this very type count there, where a class of the
  // server says so. What an output of any type gives is not known, so all count.
  const used = uses(Array.flatMap(Record.values(links), (outputs) => Record.values(outputs)))
  const usedAlike = uses(
    Array.flatMap(Record.values(specs), (spec) =>
      Array.flatMap(outputsOf(spec), (each) =>
        isExact(typeOf(each), given) && typesMatch(typeOf(each), given) ? [rowOf(links, spec, each.index)] : []
      )
    )
  )
  const isAny = isAnyType(given)
  return rank(specs, node, (spec) =>
    Array.filterMap(socketsOf(spec.inputs), (slot) => {
      const type = NodeSpec.socketType(slot)
      const exact = isExact(given, type)
      return typesMatch(given, type)
        ? Result.succeed({
            slot,
            seen: countIn(row, spec, slot.name),
            usual: Option.getOrElse(
              Record.get(exact || isAny ? used : usedAlike, inputKey(spec.classType, slot.name)),
              () => 0
            ),
            alike: likeness(output.name, slot.name),
            exact,
            socket: isSocket(slot)
          })
        : Result.failVoid
    })
  )
}

/** The classes that give an input of `node`, each with the output to link: none for one that takes no link itself. */
export const giversOf = (
  links: NodeLinks,
  specs: Specs,
  node: NodeSpec.NodeSpec,
  input: NodeSpec.InputSlot
): ReadonlyArray<Fit<Output>> => {
  const type = NodeSpec.socketType(input)
  const isAny = isAnyType(type)
  // As above: of the links of an output of any type, those to inputs of this very type.
  const takesAlike = ({ classType, input: name }: End): boolean =>
    Option.exists(Record.get(specs, classType), (spec) =>
      Array.some(
        socketsOf(spec.inputs),
        (slot) =>
          countedAs(slot.name) === name &&
          isExact(NodeSpec.socketType(slot), type) &&
          typesMatch(NodeSpec.socketType(slot), type)
      )
    )
  if (!isLinkable(input)) {
    return []
  }
  return rank(specs, node, (spec) =>
    Array.filterMap(outputsOf(spec), (slot) => {
      const given = typeOf(slot)
      const exact = isExact(given, type)
      const row = rowOf(links, spec, slot.index)
      return typesMatch(given, type)
        ? Result.succeed({
            slot,
            seen: countIn(row, node, input.name),
            usual: sumOf(exact || isAny ? endsOf(row) : Array.filter(endsOf(row), (end) => takesAlike(end))),
            alike: likeness(slot.name, input.name),
            exact,
            socket: true
          })
        : Result.failVoid
    })
  )
}
