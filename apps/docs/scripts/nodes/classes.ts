/**
 * Writes what the tools know of ComfyUI's node classes: a list of all, a file
 * for each with its drawing, its code and what the templates connect it with,
 * and the templates as graphs of classes.
 */
import { Array, Effect, Option, Order, Record, Schema, String } from "effect"
import { ApiWorkflow, NodeSpec } from "effect-comfy/workflow"
import type { Line, Setting, Value } from "../../src/data/Doc.ts"
import { classesOf } from "../../src/engine/classes.ts"
import { type Specs, typescript } from "../../src/engine/code.ts"
import { countsOf, type End, endsAt, socketFor, tally } from "../../src/tools/nodes/counting.ts"
import {
  type Entry,
  type Field,
  type Flow,
  Flows,
  type Neighbor,
  NodeCard,
  NodeIndex,
  type Socket,
  type Tie
} from "../../src/tools/nodes/Data.ts"
import type { Entry as Found } from "../collection/recipes.ts"
import { publish, publishData } from "../files.ts"
import { withStraight } from "../../src/tools/nodes/passing.ts"
import { startValues } from "../../src/tools/nodes/values.ts"
import { foldedNodes, openNode, rounded } from "./drawing.ts"

/** As many of what is connected to a socket as a page can show. */
const most = 12
/** Of what only would fit, where nobody connects anything. */
const fitting = 3
/** Of the templates that have a class. */
const shown = 8

/** The node of a program that gives what a page doesn't show the source of. */
const nowhere = "0"

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/** What takes or gives anything has one name here, which the library writes in several ways. */
const plain = (type: string): string => (String.startsWith(type, "COMFY_") ? "*" : type)
const typesOf = (type: string): ReadonlyArray<string> => String.split(plain(type), ",")
const fits = (one: string, other: string): boolean =>
  plain(one) !== "*" && plain(other) !== "*" && Array.isArrayNonEmpty(Array.intersection(typesOf(one), typesOf(other)))

interface Link {
  readonly key: string
  readonly type: string
  readonly isRequired: boolean
  readonly text: string | undefined
}

/** The inputs that only a wire can bring something to, with the first one of a list for all of it. */
const linksOf = ({ inputs }: NodeSpec.NodeSpec): ReadonlyArray<Link> =>
  Array.getSomes(
    Array.map(inputs, (input) => {
      const { spec } = input
      const one = NodeSpec.InputSpec.guards.Link(spec)
        ? Option.some(input)
        : NodeSpec.InputSpec.guards.Autogrow(spec)
          ? Array.head(NodeSpec.expandedInputs(input, undefined))
          : Option.none()
      return Option.map(
        Option.filter(one, (each) => NodeSpec.InputSpec.guards.Link(each.spec)),
        (each): Link => ({
          key: each.name,
          type: plain(NodeSpec.socketType(each)),
          isRequired: NodeSpec.InputSpec.guards.Autogrow(spec) ? spec.required && spec.min > 0 : input.required,
          text: input.tooltip ?? each.tooltip
        })
      )
    })
  )

interface Class {
  readonly name: string
  readonly title: string
  readonly category: string
  readonly spec: NodeSpec.NodeSpec
  readonly links: ReadonlyArray<Link>
  readonly width: number
  /** How many nodes of it the templates have. */
  readonly nodes: number
}

export const writeClasses = Effect.fnUntraced(function* (options: {
  readonly definitions: NodeSpec.ObjectInfo
  readonly specs: Specs
  readonly entries: ReadonlyArray<Found>
}) {
  const { definitions, entries, specs } = options
  // Those that are opened most often first.
  const templates = Array.map(
    Array.sortWith(entries, ({ recipe }) => -recipe.opened, Order.Number),
    ({ recipe: { id, title }, source: { workflow } }) => ({ id, title, workflow })
  )
  const folded = yield* foldedNodes(specs)
  const drawings = Record.fromEntries(
    yield* Effect.forEach(folded, ({ name }) =>
      Effect.map(openNode(name, specs), (drawing) => [name, drawing] as const)
    )
  )
  const drawingOf = (name: string) => Record.get(drawings, name)
  const socketsOf = (name: string): ReadonlyArray<string> =>
    Option.match(drawingOf(name), {
      onNone: () => [],
      onSome: ({ inputs }) =>
        Array.map(
          Array.filter(inputs, ({ at }) => Option.isSome(at)),
          (input) => input.name
        )
    })
  const { ties, uses } = countsOf(
    Array.map(templates, ({ workflow }) => workflow),
    (each) => socketsOf(each)
  )

  const classes: ReadonlyArray<Class> = Array.sortWith(
    Array.getSomes(
      Array.map(folded, ({ name, title, width }) =>
        Option.map(Record.get(specs, name), (spec): Class => ({
          name,
          title,
          category: Option.getOrElse(
            Option.flatMapNullishOr(Record.get(definitions, name), ({ category }) => category),
            () => ""
          ),
          spec,
          links: linksOf(spec),
          width,
          nodes: Option.match(Record.get(uses, name), { onNone: () => 0, onSome: ({ nodes }) => nodes })
        }))
      )
    ),
    (each: Class) => -each.nodes,
    Order.Number
  )
  const byName = Record.fromEntries(Array.map(classes, (each) => [each.name, each] as const))
  const neighborOf = ({ at, count, name }: End): Option.Option<Neighbor> =>
    Option.map(Record.get(byName, name), ({ title, width }) => ({ name, title, at, count, width }))

  /** Classes that would fit, the most used ones first. */
  const sourcesFor = (type: string): ReadonlyArray<End> =>
    Array.flatMap(classes, ({ name, spec: { outputs } }) =>
      Array.map(Option.toArray(Array.findFirstIndex(outputs, (output) => fits(output.type, type))), (output) => ({
        name,
        at: `${output}`,
        count: 0
      }))
    )
  const targetsFor = (type: string): ReadonlyArray<End> =>
    Array.flatMap(classes, ({ links, name }) =>
      Array.map(Option.toArray(Array.findFirst(links, (link) => fits(link.type, type))), ({ key }) => ({
        name,
        at: key,
        count: 0
      }))
    )
  /** What a page shows at a socket, and how much more there is. */
  const connected = (ends: ReadonlyArray<End>) => ({
    neighbors: Array.getSomes(Array.map(Array.take(ends, most), (end) => neighborOf(end))),
    others: Math.max(0, ends.length - most)
  })

  const valuesOf = (name: string, key: string): Field["values"] =>
    Option.getOrElse(
      Option.flatMap(Record.get(uses, name), (each) => Record.get(each.values, key)),
      () => []
    )
  const settingsOf = (name: string, inputs: Readonly<Record<string, Value>>): ReadonlyArray<Setting> =>
    Option.match(Record.get(classesOf({ "1": { class_type: name, inputs } }, specs), name), {
      onNone: () => [],
      onSome: ({ settings }) => settings
    })
  const startsWith = (name: string, inputs: Readonly<Record<string, Value>>) =>
    startValues(Array.map(settingsOf(name, inputs), (each) => ({ ...each, values: valuesOf(name, each.key) })))

  /**
   * A node with all that its class asks for, so that the code can call the
   * class: `wires`, and one from `nowhere` for each input that still needs one.
   */
  const completeNode = (name: string, wires: Readonly<Record<string, readonly [string, number]>>): ApiWorkflow.ApiNode => ({
    class_type: name,
    inputs: {
      ...Record.fromEntries(
        Array.map(
          Array.filter(
            Option.match(Record.get(byName, name), { onNone: () => [], onSome: ({ links }) => links }),
            ({ isRequired }) => isRequired
          ),
          ({ key }) => [key, [nowhere, 0]] as const
        )
      ),
      // Twice, since what is chosen for one input can add others.
      ...startsWith(name, startsWith(name, {})),
      ...wires
    }
  })

  /** The statement of a node, in a program that also makes what people connect to it most often. */
  const statementOf = Effect.fnUntraced(function* (name: string, inputs: ReadonlyArray<Socket>) {
    const sources = Array.getSomes(
      Array.map(inputs, ({ key, neighbors }) =>
        Option.map(Array.head(neighbors), ({ at, name: from }) => ({ key, from, output: Number(at) }))
      )
    )
    const prompt: ApiWorkflow.Nodes = {
      // A class that nobody knows, whose output fits everywhere.
      [nowhere]: { class_type: "Nowhere", inputs: {} },
      ...Record.fromEntries(
        Array.map(sources, ({ from }, index) => [`${index + 2}`, completeNode(from, {})] as const)
      ),
      "1": completeNode(
        name,
        Record.fromEntries(Array.map(sources, ({ key, output }, index) => [key, [`${index + 2}`, output]] as const))
      )
    }
    const { lines, statements } = yield* typescript(prompt, specs, () => false)
    return Option.match(
      Array.findFirst(statements, ({ node }) => node === "1"),
      { onNone: (): ReadonlyArray<Line> => [], onSome: ({ from, to }) => lines.slice(from, to + 1) }
    )
  })

  const cardOf = Effect.fnUntraced(function* ({ category, links, name, nodes, spec, title, width }: Class) {
    const drawing = yield* Effect.fromOption(drawingOf(name))
    const isUsed = nodes > 0
    const inputs = Array.getSomes(
      Array.map(drawing.inputs, ({ at, color, label, name: key, type }) =>
        Option.map(at, (place): Socket => {
          const link = Option.getOrUndefined(Array.findFirst(links, (each) => each.key === key))
          return {
            key,
            label,
            type: plain(type),
            color,
            ...(link?.text !== undefined && { text: link.text }),
            ...(link?.isRequired === true && { isRequired: true as const }),
            at: drawing.inside(place),
            ...connected(
              isUsed ? endsAt(ties, { side: "inputs", name, key }) : Array.take(sourcesFor(plain(type)), fitting)
            )
          }
        })
      )
    )
    const outputs = Array.getSomes(
      Array.map(drawing.outputs, ({ at, color, label, type }, output) =>
        Option.map(at, (place): Socket => ({
          key: `${output}`,
          label,
          type: plain(type),
          color,
          at: drawing.inside(place),
          ...connected(
            isUsed ? endsAt(ties, { side: "outputs", name, output }) : Array.take(targetsFor(plain(type)), fitting)
          )
        }))
      )
    )
    const own = Record.get(uses, name)
    // Some that a wire can come to have a widget of their own instead of a socket, such as a color.
    const isSocket = (key: string): boolean => Array.some(inputs, (input) => input.key === key)
    const fields = Array.map(
      Array.filter(settingsOf(name, {}), ({ key, type }) => !isSocket(key) && type !== "rows" && type !== "list"),
      (setting): Field => {
        const values = valuesOf(name, setting.key)
        return {
          ...setting,
          ...Record.getSomes({
            row: Option.map(
              Option.flatMap(
                Array.findFirst(drawing.widgets, (widget) => widget.name === setting.key),
                (widget) => widget.box
              ),
              (box) => drawing.inside(box)
            )
          }),
          values: Array.take(values, 8),
          set: Array.reduce(values, 0, (sum, { count }) => sum + count),
          wired: Option.getOrElse(
            Option.flatMap(own, (each) => Record.get(each.wired, setting.key)),
            () => 0
          )
        }
      }
    )
    const card: NodeCard = {
      name,
      title,
      category,
      ...Record.getSomes({
        text: Option.filter(Option.fromUndefinedOr(spec.description), (one) => String.isNonEmpty(one))
      }),
      ...(spec.outputNode && { isEnd: true as const }),
      ...(spec.apiNode === true && { isPaid: true as const }),
      nodes,
      flows: Option.match(own, { onNone: () => 0, onSome: (each) => each.flows }),
      all: templates.length,
      open: drawing.scene,
      width,
      inputs,
      outputs,
      fields,
      code: yield* statementOf(name, inputs),
      used: Array.map(
        Array.take(
          Array.filter(templates, ({ workflow }) =>
            Array.some(Record.values(workflow), ({ class_type }) => class_type === name)
          ),
          shown
        ),
        (recipe) => ({ id: recipe.id, title: recipe.title })
      )
    }
    const written = yield* Schema.encodeEffect(NodeCard)(card)
    yield* publish(`data/nodes/${name}.json`, yield* toJson({ ...written, open: rounded(written.open) }))
  })
  yield* Effect.forEach(classes, (each) => cardOf(each), { discard: true })

  const places = Record.fromEntries(Array.map(classes, ({ name }, index) => [name, index] as const))
  const placeOf = (name: string): number => Option.getOrElse(Record.get(places, name), () => -1)
  const typeOfOutput = (name: string, output: number): string =>
    Option.match(
      Option.flatMap(Record.get(byName, name), ({ spec }) => Array.get(spec.outputs, output)),
      { onNone: () => "*", onSome: ({ type }) => plain(type) }
    )
  /** What an output gives in a workflow, also one that gives whatever came to its node. */
  const broughtBy = (
    workflow: ApiWorkflow.Nodes,
    { id, slot }: ApiWorkflow.LinkSource,
    seen: ReadonlyArray<string> = []
  ): Option.Option<string> =>
    Option.flatMap(Record.get(workflow, id), ({ class_type: name, inputs }) => {
      const type = typeOfOutput(name, slot)
      if (type !== "*") {
        return Option.some(type)
      }
      const several = Array.filter(
        Option.match(Record.get(byName, name), { onNone: () => [], onSome: ({ links }) => links }),
        (link) => link.type === "*" || typesOf(link.type).length > 1
      )
      return seen.includes(id)
        ? Option.none()
        : Array.findFirst(several, ({ key }) =>
            Option.flatMap(
              Option.flatMap(Record.get(inputs, key), (value) => ApiWorkflow.followLink(workflow, value)),
              (source) => broughtBy(workflow, source, [...seen, id])
            )
          )
    })
  const wires = Array.flatMap(templates, ({ workflow }) =>
    Array.flatMap(Record.values(workflow), ({ class_type: to, inputs }) =>
      Array.getSomes(
        Array.map(Record.toEntries(inputs), ([input, value]) =>
          Option.flatMap(ApiWorkflow.followLink(workflow, value), (source) =>
            Option.map(Record.get(workflow, source.id), ({ class_type: from }) => ({
              from,
              source,
              to,
              key: socketFor(socketsOf(to), input),
              workflow
            }))
          )
        )
      )
    )
  )
  /** The type of a wire. Where neither of its ends says it, it is what it brings in most workflows. */
  const typeOf = (from: string, output: number, to: string, key: string): string => {
    const given = typeOfOutput(from, output)
    const taken = Option.match(
      Option.flatMap(drawingOf(to), ({ inputs }) => Array.findFirst(inputs, ({ name }) => name === key)),
      { onNone: () => "*", onSome: ({ type }) => plain(type) }
    )
    if (given !== "*" || (taken !== "*" && typesOf(taken).length === 1)) {
      return given === "*" ? taken : given
    }
    const brought = Array.getSomes(
      Array.map(
        Array.filter(
          wires,
          (wire) => wire.from === from && wire.source.slot === output && wire.to === to && wire.key === key
        ),
        ({ source, workflow }) => broughtBy(workflow, source)
      )
    )
    return Option.match(Array.head(tally(brought, (type) => type)), {
      onNone: () => taken,
      onSome: ({ one }) => one
    })
  }
  yield* publishData("nodes/index", NodeIndex, {
    flows: templates.length,
    nodes: Array.reduce(classes, 0, (sum, { nodes }) => sum + nodes),
    entries: Array.map(classes, ({ category, links, name, nodes, spec, title, width }): Entry => ({
      name,
      title,
      category,
      takes: Array.dedupe(Array.flatMap(links, ({ type }) => typesOf(type))),
      gives: Array.map(spec.outputs, ({ type }) => plain(type)),
      needs: Array.map(
        Array.filter(links, ({ isRequired }) => isRequired),
        ({ key, type }) => [key, type] as const
      ),
      nodes,
      width,
      ...(spec.outputNode && { isEnd: true as const }),
      ...(spec.apiNode === true && { isPaid: true as const })
    })),
    ties: Array.map(ties, ({ count, from, key, output, to }): Tie => [
      placeOf(from),
      output,
      placeOf(to),
      key,
      typeOf(from, output, to, key),
      count
    ])
  })
  /** The inputs of a class that it gives back as they come, whatever it is. */
  const passing = Record.fromEntries(
    Array.map(classes, ({ links, name, spec }) => [
      name,
      Array.some(spec.outputs, ({ type }) => plain(type) === "*")
        ? Array.map(
            Array.filter(links, ({ type }) => typesOf(type).includes("*")),
            ({ key }) => key
          )
        : []
    ])
  )
  const passesOf = (name: string): ReadonlyArray<string> => Option.getOrElse(Record.get(passing, name), () => [])
  yield* publishData("nodes/flows", Flows, {
    classes: Array.map(
      Array.filter(classes, ({ nodes }) => nodes > 0),
      ({ name }) => name
    ),
    flows: Array.map(templates, ({ id, title, workflow }): Flow => {
      const ids = Record.fromEntries(Array.map(Record.keys(workflow), (node, index) => [node, index] as const))
      const names = Array.map(Record.values(workflow), ({ class_type: name }) => name)
      const wires = Array.flatMap(Record.values(workflow), ({ class_type: name, inputs }, to) =>
        Array.getSomes(
          Array.map(Record.toEntries(inputs), ([key, value]) =>
            Option.flatMap(ApiWorkflow.followLink(workflow, value), ({ id: source, slot }) =>
              Option.map(Record.get(ids, source), (from) => [from, slot, to, socketFor(socketsOf(name), key)] as const)
            )
          )
        )
      )
      return {
        id,
        title,
        nodes: Array.map(names, (name) => placeOf(name)),
        wires: withStraight(wires, (node, key) => passesOf(names[node] ?? "").includes(key))
      }
    })
  })
})
