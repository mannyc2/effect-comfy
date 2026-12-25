/** A workflow as TypeScript and as JSON, whose every value is known by its node and input. */
import { Array, Effect, Option, Predicate, Record, String } from "effect"
import { GraphCodegen } from "effect-comfy/graph"
import { ApiWorkflow, type NodeSpec } from "effect-comfy/workflow"
import type { LinkedCode, Statement } from "../data/Doc.ts"
import { jsonOf } from "../value/json.ts"
import { lineAt, linesOf, type Mark } from "./tokens.ts"

export type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

/** The type of a node's output. */
export const typeOfOutput = (workflow: ApiWorkflow.Nodes, specs: Specs, node: string, output: number) =>
  Option.map(
    Option.flatMap(
      Option.flatMap(Record.get(workflow, node), ({ class_type: classType }) => Record.get(specs, classType)),
      ({ outputs }) => Array.get(outputs, output)
    ),
    ({ type }) => type
  )

const linked = (
  source: string,
  marks: ReadonlyArray<Mark>,
  spans: ReadonlyArray<GraphCodegen.Span & { readonly nodeId: string }>
): LinkedCode => {
  const at = lineAt(source)
  return {
    source,
    lines: linesOf(source, marks),
    statements: Array.map(spans, ({ end, nodeId, start }): Statement => ({
      node: nodeId,
      from: at(start),
      to: at(end)
    }))
  }
}

/** As wide as the column that shows it. */
export const width = 76

// What the generator says of the file as a whole, which the page around it says better.
const footnote = /\/\*\*\n \* Written by `comfy to-ts`[\s\S]*?\*\/\n/

export const typescript = Effect.fnUntraced(function* (
  workflow: ApiWorkflow.Nodes,
  specs: Specs,
  /** Whether the graph shows an input. What can be seen there is written here, also where the class would send it anyway. */
  isShown: (node: string, input: string) => boolean
) {
  const { nodes, source } = yield* GraphCodegen.generate(workflow, specs, {
    width,
    omitDefaults: true,
    writeDefault: isShown
  })
  const marks = Array.flatMap(nodes, ({ inputs, names, nodeId }): ReadonlyArray<Mark> => {
    const wireOf = (output: number) =>
      Option.getOrUndefined(Option.map(typeOfOutput(workflow, specs, nodeId, output), (wire) => ({ wire })))
    return [
      ...Array.map(names, ({ end, output, start }) => ({
        start,
        end,
        token: { output: true as const, ...wireOf(Option.getOrElse(output, () => 0)) }
      })),
      ...Array.flatMap(inputs, ({ end, key, start, value }): ReadonlyArray<Mark> => {
        const wire = Option.map(
          Option.flatMap(
            Option.flatMap(Record.get(workflow, nodeId), (node) => Record.get(node.inputs, key)),
            (link) => ApiWorkflow.followLink(workflow, link)
          ),
          ({ id, slot }) => Option.getOrElse(typeOfOutput(workflow, specs, id, slot), () => "*")
        )
        return [
          { start, end, token: { input: key } },
          { start: value.start, end: value.end, token: { input: key, ...Record.getSomes({ wire }) } }
        ]
      })
    ]
  })
  return linked(String.trimEnd(String.replace(source, footnote, "")), marks, nodes)
})

/** The API format with each link on one line, and a node on one where it fits. */
export const json = (workflow: ApiWorkflow.Nodes, specs: Specs): LinkedCode => {
  const marks: Array<Mark> = []
  const spans: Array<GraphCodegen.Span & { readonly nodeId: string }> = []
  const nodes = Record.toEntries(workflow)
  let source = "{\n"
  for (const [index, [nodeId, { class_type: classType, inputs }]] of nodes.entries()) {
    const written = Array.map(Record.toEntries(inputs), ([key, value]) => {
      const link = ApiWorkflow.followLink(workflow, value)
      return {
        key,
        text: Option.match(link, { onNone: () => jsonOf(value), onSome: ({ id, slot }) => `[${jsonOf(id)}, ${slot}]` }),
        wire: Option.map(link, ({ id, slot }) => Option.getOrElse(typeOfOutput(workflow, specs, id, slot), () => "*"))
      }
    })
    const start = source.length
    const flat = `  ${jsonOf(nodeId)}: { "class_type": ${jsonOf(classType)}, "inputs": { ${Array.join(
      Array.map(written, ({ key, text }) => `${jsonOf(key)}: ${text}`),
      ", "
    )} } }`
    const isFlat = flat.length < width - 4
    const [open, before, between, close] = isFlat
      ? [`{ "class_type": ${jsonOf(classType)}, "inputs": { `, "", ", ", " } }"]
      : [`{\n    "class_type": ${jsonOf(classType)},\n    "inputs": {\n`, "      ", ",\n", "\n    }\n  }"]
    source += `  ${jsonOf(nodeId)}: ${open}`
    for (const [place, { key, text, wire }] of written.entries()) {
      source += `${place === 0 ? "" : between}${before}`
      const from = source.length
      source += `${jsonOf(key)}: `
      marks.push(
        { start: from, end: source.length + text.length, token: { input: key } },
        { start: source.length, end: source.length + text.length, token: { input: key, ...Record.getSomes({ wire }) } }
      )
      source += text
    }
    source += close
    spans.push({ nodeId, start, end: source.length })
    source += index === nodes.length - 1 ? "\n" : ",\n"
  }
  return linked(`${source}}`, marks, spans)
}

/** Whether an input holds one of the values that a page can show and change. */
export const isValue = (value: unknown): value is string | number | boolean =>
  Predicate.isString(value) ||
  Predicate.isBoolean(value) ||
  (Predicate.isNumber(value) && globalThis.Number.isFinite(value))
